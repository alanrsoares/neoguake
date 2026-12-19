use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct Config {
    pub font: String,
    pub background_opacity: f32,
    pub scrollback_lines: i64,
    pub unfocused_split_opacity: f64,
    pub hide_mouse_while_typing: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            font: "MesloLGS Nerd Font 13".to_string(),
            background_opacity: 0.92,
            scrollback_lines: 10_000,
            unfocused_split_opacity: 0.72,
            hide_mouse_while_typing: true,
        }
    }
}

impl Config {
    pub fn config_path() -> Option<PathBuf> {
        let base = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config")))?;
        Some(base.join("neoguake").join("config"))
    }

    /// Load Ghostty-style `key = value` config from `~/.config/neoguake/config`.
    /// Missing file or invalid lines gracefully fall back to defaults.
    pub fn load() -> Self {
        let Some(path) = Self::config_path() else {
            return Self::default();
        };
        let Ok(contents) = fs::read_to_string(path) else {
            return Self::default();
        };
        Self::parse(&contents)
    }

    fn parse(contents: &str) -> Self {
        let mut cfg = Self::default();

        for raw_line in contents.lines() {
            let line = raw_line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            let key = k.trim();
            let val = v.trim().trim_matches('"');
            match key {
                "font" | "font-family" if !val.is_empty() => cfg.font = val.to_string(),
                "background-opacity" => {
                    if let Ok(n) = val.parse::<f32>()
                        && n.is_finite()
                    {
                        cfg.background_opacity = n.clamp(0.1, 1.0);
                    }
                }
                "scrollback-lines" => {
                    if let Ok(n) = val.parse::<i64>() {
                        cfg.scrollback_lines = n.max(-1);
                    }
                }
                "unfocused-split-opacity" => {
                    if let Ok(n) = val.parse::<f64>()
                        && n.is_finite()
                    {
                        cfg.unfocused_split_opacity = n.clamp(0.2, 1.0);
                    }
                }
                "hide-mouse-while-typing" => {
                    if let Ok(b) = val.parse::<bool>() {
                        cfg.hide_mouse_while_typing = b;
                    }
                }
                _ => {}
            }
        }

        cfg
    }
}

#[cfg(test)]
mod tests {
    use super::Config;

    #[test]
    fn ignores_non_finite_opacity_values() {
        let cfg = Config::parse(
            "background-opacity = NaN\nunfocused-split-opacity = inf\n",
        );
        let defaults = Config::default();
        assert_eq!(cfg.background_opacity, defaults.background_opacity);
        assert_eq!(cfg.unfocused_split_opacity, defaults.unfocused_split_opacity);
    }

    #[test]
    fn clamps_valid_settings_and_handles_comments() {
        let cfg = Config::parse(
            r#"
            # comment
            font = "JetBrains Mono 12"
            background-opacity = 0.01
            unfocused-split-opacity = 2.5
            scrollback-lines = -99
            hide-mouse-while-typing = false
            "#,
        );
        assert_eq!(cfg.font, "JetBrains Mono 12");
        assert_eq!(cfg.background_opacity, 0.1);
        assert_eq!(cfg.unfocused_split_opacity, 1.0);
        assert_eq!(cfg.scrollback_lines, -1);
        assert!(!cfg.hide_mouse_while_typing);
    }
}
