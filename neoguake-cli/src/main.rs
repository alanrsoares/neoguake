use std::collections::HashMap;

use clap::{Parser, Subcommand, ValueEnum};
use zbus::Connection;
use zbus::zvariant::Value;

const SHELL_BUS: &str = "org.neoguake.Shell";
const SHELL_PATH: &str = "/org/neoguake/Shell";
const GHOSTTY_BUS: &str = "org.neoguake.Ghostty";
const GHOSTTY_PATH: &str = "/org/neoguake/Ghostty";
const GTK_ACTIONS_IFACE: &str = "org.gtk.Actions";

type ShellStatus = (
    bool,
    bool,
    bool,
    i32,
    i32,
    String,
    String,
    String,
    bool,
    String,
);

#[derive(Parser)]
#[command(
    name = "neoguake",
    version,
    about = "Control the Neoguake Ghostty drop-down terminal"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Clone, Copy, ValueEnum)]
enum ModeArg {
    On,
    Off,
    Toggle,
}

#[derive(Subcommand)]
enum Commands {
    /// Toggle dropdown terminal visibility
    Toggle,
    /// Show the dropdown terminal
    Show,
    /// Hide the dropdown terminal
    Hide,
    /// Get or set terminal height percentage (e.g. 45, +5, -5)
    Height {
        /// Absolute percentage (15-100) or signed delta (+N / -N)
        #[arg(allow_hyphen_values = true)]
        value: Option<String>,
    },
    /// Pin or unpin the terminal so focus loss and Overview keep it open
    Pin {
        #[arg(value_enum, default_value_t = ModeArg::Toggle)]
        mode: ModeArg,
    },
    /// Toggle or set fullscreen mode
    Fullscreen {
        #[arg(value_enum, default_value_t = ModeArg::Toggle)]
        mode: ModeArg,
    },
    /// Open a new tab in the running Neoguake Ghostty instance
    NewTab,
    /// Reload Ghostty configuration live
    Reload,
    /// Print extension, Ghostty, and layout status
    Status,
    /// Quit the Neoguake Ghostty instance
    Quit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HeightChange {
    Set(i32),
    Adjust(i32),
}

fn parse_height_arg(raw: &str) -> Result<HeightChange, String> {
    let trimmed = raw.trim().trim_end_matches('%');
    if let Some(rest) = trimmed.strip_prefix('+') {
        let delta = rest
            .parse::<i32>()
            .map_err(|_| format!("invalid height delta '{raw}'; expected e.g. +5 or -5"))?;
        return Ok(HeightChange::Adjust(delta));
    }
    if trimmed.starts_with('-') {
        let delta = trimmed
            .parse::<i32>()
            .map_err(|_| format!("invalid height delta '{raw}'; expected e.g. +5 or -5"))?;
        return Ok(HeightChange::Adjust(delta));
    }
    let value = trimmed
        .parse::<i32>()
        .map_err(|_| format!("invalid height '{raw}'; expected 15-100, +N, or -N"))?;
    if !(15..=100).contains(&value) {
        return Err(format!(
            "height {value} out of range; expected a value between 15 and 100"
        ));
    }
    Ok(HeightChange::Set(value))
}

async fn name_has_owner(conn: &Connection, name: &str) -> bool {
    conn.call_method(
        Some("org.freedesktop.DBus"),
        "/org/freedesktop/DBus",
        Some("org.freedesktop.DBus"),
        "NameHasOwner",
        &(name,),
    )
    .await
    .ok()
    .and_then(|reply| reply.body().deserialize::<bool>().ok())
    .unwrap_or(false)
}

async fn require_shell(conn: &Connection) -> Result<(), Box<dyn std::error::Error>> {
    if !name_has_owner(conn, SHELL_BUS).await {
        return Err(
            "GNOME Shell extension (org.neoguake.Shell) is not active. Enable neoguake@alanrsoares.me first."
                .into(),
        );
    }
    Ok(())
}

async fn call_shell(conn: &Connection, method: &str) -> Result<(), Box<dyn std::error::Error>> {
    require_shell(conn).await?;
    conn.call_method(Some(SHELL_BUS), SHELL_PATH, Some(SHELL_BUS), method, &())
        .await?;
    Ok(())
}

async fn activate_ghostty_action(
    conn: &Connection,
    action: &str,
    hint: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    if !name_has_owner(conn, GHOSTTY_BUS).await {
        return Err(
            "Neoguake Ghostty instance (org.neoguake.Ghostty) is not running. Run `neoguake show` first."
                .into(),
        );
    }

    let params: Vec<Value<'_>> = Vec::new();
    let platform_data: HashMap<&str, Value<'_>> = HashMap::new();
    if let Err(err) = conn
        .call_method(
            Some(GHOSTTY_BUS),
            GHOSTTY_PATH,
            Some(GTK_ACTIONS_IFACE),
            "Activate",
            &(action, params, platform_data),
        )
        .await
    {
        return Err(format!(
            "Failed to activate Ghostty action '{action}': {err}. {hint}"
        )
        .into());
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();
    let conn = Connection::session().await?;

    match cli.command {
        Commands::Toggle => call_shell(&conn, "Toggle").await?,
        Commands::Show => call_shell(&conn, "Show").await?,
        Commands::Hide => call_shell(&conn, "Hide").await?,
        Commands::Height { value } => {
            require_shell(&conn).await?;
            match value {
                None => {
                    let reply = conn
                        .call_method(
                            Some(SHELL_BUS),
                            SHELL_PATH,
                            Some(SHELL_BUS),
                            "GetHeight",
                            &(),
                        )
                        .await?;
                    let height: i32 = reply.body().deserialize()?;
                    println!("{height}%");
                }
                Some(raw) => match parse_height_arg(&raw)? {
                    HeightChange::Set(height) => {
                        conn.call_method(
                            Some(SHELL_BUS),
                            SHELL_PATH,
                            Some(SHELL_BUS),
                            "SetHeight",
                            &(height,),
                        )
                        .await?;
                    }
                    HeightChange::Adjust(delta) => {
                        conn.call_method(
                            Some(SHELL_BUS),
                            SHELL_PATH,
                            Some(SHELL_BUS),
                            "AdjustHeight",
                            &(delta,),
                        )
                        .await?;
                    }
                },
            }
        }
        Commands::Pin { mode } => {
            require_shell(&conn).await?;
            match mode {
                ModeArg::On => {
                    conn.call_method(
                        Some(SHELL_BUS),
                        SHELL_PATH,
                        Some(SHELL_BUS),
                        "SetPinned",
                        &(true,),
                    )
                    .await?;
                }
                ModeArg::Off => {
                    conn.call_method(
                        Some(SHELL_BUS),
                        SHELL_PATH,
                        Some(SHELL_BUS),
                        "SetPinned",
                        &(false,),
                    )
                    .await?;
                }
                ModeArg::Toggle => {
                    conn.call_method(
                        Some(SHELL_BUS),
                        SHELL_PATH,
                        Some(SHELL_BUS),
                        "TogglePin",
                        &(),
                    )
                    .await?;
                }
            }
        }
        Commands::Fullscreen { mode } => {
            require_shell(&conn).await?;
            match mode {
                ModeArg::On => {
                    conn.call_method(
                        Some(SHELL_BUS),
                        SHELL_PATH,
                        Some(SHELL_BUS),
                        "SetFullscreen",
                        &(true,),
                    )
                    .await?;
                }
                ModeArg::Off => {
                    conn.call_method(
                        Some(SHELL_BUS),
                        SHELL_PATH,
                        Some(SHELL_BUS),
                        "SetFullscreen",
                        &(false,),
                    )
                    .await?;
                }
                ModeArg::Toggle => {
                    conn.call_method(
                        Some(SHELL_BUS),
                        SHELL_PATH,
                        Some(SHELL_BUS),
                        "ToggleFullscreen",
                        &(),
                    )
                    .await?;
                }
            }
        }
        Commands::NewTab => {
            activate_ghostty_action(
                &conn,
                "new-tab",
                "Try pressing Ctrl+Shift+T inside Ghostty.",
            )
            .await?;
        }
        Commands::Reload => {
            activate_ghostty_action(
                &conn,
                "reload-config",
                "Try pressing Ctrl+Shift+, inside Ghostty.",
            )
            .await?;
        }
        Commands::Status => {
            let shell_active = name_has_owner(&conn, SHELL_BUS).await;
            if shell_active {
                let reply = conn
                    .call_method(
                        Some(SHELL_BUS),
                        SHELL_PATH,
                        Some(SHELL_BUS),
                        "GetStatus",
                        &(),
                    )
                    .await?;
                let (
                    visible,
                    pinned,
                    fullscreen,
                    height,
                    width,
                    edge,
                    alignment,
                    monitor_mode,
                    ghostty_running,
                    config_path,
                ): ShellStatus = reply.body().deserialize()?;
                println!(
                    "extension:  active\nghostty:    {}\nvisible:    {}\npinned:     {}\nfullscreen: {}\nsize:       {}% x {}%\ndock:       {} ({})\nmonitor:    {}\nconfig:     {}",
                    if ghostty_running { "running" } else { "stopped" },
                    if visible { "yes" } else { "no" },
                    if pinned { "yes" } else { "no" },
                    if fullscreen { "yes" } else { "no" },
                    width,
                    height,
                    edge,
                    alignment,
                    monitor_mode,
                    config_path,
                );
            } else {
                let ghostty_running = name_has_owner(&conn, GHOSTTY_BUS).await;
                println!(
                    "extension:  inactive\nghostty:    {}",
                    if ghostty_running { "running" } else { "stopped" }
                );
            }
        }
        Commands::Quit => {
            if name_has_owner(&conn, SHELL_BUS).await {
                conn.call_method(Some(SHELL_BUS), SHELL_PATH, Some(SHELL_BUS), "Quit", &())
                    .await?;
            } else if name_has_owner(&conn, GHOSTTY_BUS).await {
                activate_ghostty_action(
                    &conn,
                    "quit",
                    "Close the Ghostty window directly.",
                )
                .await?;
            }
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{HeightChange, parse_height_arg};

    #[test]
    fn parses_absolute_and_relative_heights() {
        assert_eq!(parse_height_arg("45"), Ok(HeightChange::Set(45)));
        assert_eq!(parse_height_arg("60%"), Ok(HeightChange::Set(60)));
        assert_eq!(parse_height_arg("+5"), Ok(HeightChange::Adjust(5)));
        assert_eq!(parse_height_arg("-10"), Ok(HeightChange::Adjust(-10)));
        assert_eq!(parse_height_arg("-5%"), Ok(HeightChange::Adjust(-5)));
    }

    #[test]
    fn rejects_invalid_or_out_of_range_heights() {
        assert!(parse_height_arg("10").is_err());
        assert!(parse_height_arg("105").is_err());
        assert!(parse_height_arg("abc").is_err());
        assert!(parse_height_arg("+abc").is_err());
    }
}
