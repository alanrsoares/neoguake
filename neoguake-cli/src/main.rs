use clap::{Parser, Subcommand, ValueEnum};
use zbus::Connection;

const SHELL_BUS: &str = "org.neoguake.Shell";
const SHELL_PATH: &str = "/org/neoguake/Shell";
const DAEMON_BUS: &str = "org.neoguake.Daemon";
const DAEMON_PATH: &str = "/org/neoguake/Daemon";

#[derive(Parser)]
#[command(
    name = "neoguake",
    version,
    about = "Control the Neoguake drop-down terminal"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Clone, Copy, ValueEnum)]
enum SplitArg {
    Horizontal,
    Vertical,
}

#[derive(Subcommand)]
enum Commands {
    /// Toggle dropdown terminal visibility
    Toggle,
    /// Show the dropdown terminal
    Show,
    /// Hide the dropdown terminal
    Hide,
    /// Run a command in the active terminal pane
    Run {
        /// Command to send to the terminal
        #[arg(required = true, num_args = 1..)]
        command: Vec<String>,
    },
    /// Open a new terminal tab
    NewTab {
        /// Optional working directory for the new tab
        #[arg(long)]
        cwd: Option<String>,
    },
    /// Split the active terminal pane
    Split {
        /// Split orientation
        #[arg(value_enum, default_value_t = SplitArg::Horizontal)]
        direction: SplitArg,
    },
    /// Print daemon and GNOME Shell extension status
    Status,
    /// Reload ~/.config/neoguake/config live
    Reload,
    /// Quit the background daemon
    Quit,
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

async fn active_backend(conn: &Connection) -> Option<String> {
    conn.call_method(
        Some(SHELL_BUS),
        SHELL_PATH,
        Some(SHELL_BUS),
        "GetBackend",
        &(),
    )
    .await
    .ok()
    .and_then(|reply| reply.body().deserialize::<String>().ok())
}

async fn ensure_daemon_target(
    conn: &Connection,
    command: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    if name_has_owner(conn, DAEMON_BUS).await {
        return Ok(());
    }
    if name_has_owner(conn, SHELL_BUS).await
        && active_backend(conn).await.as_deref() == Some("ghostty")
    {
        return Err(format!(
            "'neoguake {command}' only controls the vte4 daemon backend, but the active backend is 'ghostty'. Switch backend in Extension Preferences or start neoguake-daemon."
        )
        .into());
    }
    Ok(())
}

async fn call_shell_or_daemon(
    conn: &Connection,
    shell_method: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    if name_has_owner(conn, SHELL_BUS).await {
        conn.call_method(
            Some(SHELL_BUS),
            SHELL_PATH,
            Some(SHELL_BUS),
            shell_method,
            &(),
        )
        .await?;
        return Ok(());
    }

    eprintln!(
        "Note: GNOME Shell extension ({SHELL_BUS}) is not active; falling back to daemon directly."
    );
    match shell_method {
        "Show" => {
            conn.call_method(Some(DAEMON_BUS), DAEMON_PATH, Some(DAEMON_BUS), "Present", &())
                .await?;
        }
        "Hide" => {
            conn.call_method(Some(DAEMON_BUS), DAEMON_PATH, Some(DAEMON_BUS), "Withdraw", &())
                .await?;
        }
        "Toggle" => {
            let reply = conn
                .call_method(Some(DAEMON_BUS), DAEMON_PATH, Some(DAEMON_BUS), "IsVisible", &())
                .await?;
            let visible: bool = reply.body().deserialize()?;
            let method = if visible { "Withdraw" } else { "Present" };
            conn.call_method(Some(DAEMON_BUS), DAEMON_PATH, Some(DAEMON_BUS), method, &())
                .await?;
        }
        _ => {}
    }

    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();
    let conn = Connection::session().await?;

    match cli.command {
        Commands::Toggle => call_shell_or_daemon(&conn, "Toggle").await?,
        Commands::Show => call_shell_or_daemon(&conn, "Show").await?,
        Commands::Hide => call_shell_or_daemon(&conn, "Hide").await?,
        Commands::Run { command } => {
            ensure_daemon_target(&conn, "run").await?;
            let joined = command.join(" ");
            conn.call_method(
                Some(DAEMON_BUS),
                DAEMON_PATH,
                Some(DAEMON_BUS),
                "RunCommand",
                &(joined.as_str(),),
            )
            .await?;
        }
        Commands::NewTab { cwd } => {
            ensure_daemon_target(&conn, "new-tab").await?;
            let dir = cwd.unwrap_or_default();
            conn.call_method(
                Some(DAEMON_BUS),
                DAEMON_PATH,
                Some(DAEMON_BUS),
                "NewTab",
                &(dir.as_str(),),
            )
            .await?;
        }
        Commands::Split { direction } => {
            ensure_daemon_target(&conn, "split").await?;
            let dir = match direction {
                SplitArg::Horizontal => "horizontal",
                SplitArg::Vertical => "vertical",
            };
            conn.call_method(
                Some(DAEMON_BUS),
                DAEMON_PATH,
                Some(DAEMON_BUS),
                "Split",
                &(dir,),
            )
            .await?;
        }
        Commands::Status => {
            let shell_active = name_has_owner(&conn, SHELL_BUS).await;
            let daemon_active = name_has_owner(&conn, DAEMON_BUS).await;
            let backend = if shell_active {
                active_backend(&conn).await
            } else {
                None
            };
            let visible = if shell_active {
                conn.call_method(Some(SHELL_BUS), SHELL_PATH, Some(SHELL_BUS), "IsVisible", &())
                    .await
                    .ok()
                    .and_then(|r| r.body().deserialize::<bool>().ok())
                    .unwrap_or(false)
            } else if daemon_active {
                conn.call_method(Some(DAEMON_BUS), DAEMON_PATH, Some(DAEMON_BUS), "IsVisible", &())
                    .await
                    .ok()
                    .and_then(|r| r.body().deserialize::<bool>().ok())
                    .unwrap_or(false)
            } else {
                false
            };
            println!(
                "extension: {}\nbackend:   {}\ndaemon:    {}\nvisible:   {}",
                if shell_active { "active" } else { "inactive" },
                backend.as_deref().unwrap_or("unknown"),
                if daemon_active { "running" } else { "stopped" },
                if visible { "yes" } else { "no" },
            );
        }
        Commands::Reload => {
            ensure_daemon_target(&conn, "reload").await?;
            conn.call_method(
                Some(DAEMON_BUS),
                DAEMON_PATH,
                Some(DAEMON_BUS),
                "ReloadConfig",
                &(),
            )
            .await?;
        }
        Commands::Quit => {
            if name_has_owner(&conn, DAEMON_BUS).await {
                conn.call_method(Some(DAEMON_BUS), DAEMON_PATH, Some(DAEMON_BUS), "Quit", &())
                    .await?;
            }
        }
    }

    Ok(())
}
