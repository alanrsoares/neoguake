use tokio::sync::{mpsc, oneshot};
use zbus::interface;

#[derive(Debug)]
pub enum DaemonCommand {
    Present,
    Withdraw,
    IsVisible(oneshot::Sender<bool>),
    RunCommand(String),
    NewTab(Option<String>),
    Split(SplitDirection),
    ReloadConfig,
    Quit,
}

#[derive(Debug, Clone, Copy)]
pub enum SplitDirection {
    Horizontal,
    Vertical,
}

pub struct DaemonDbus {
    sender: mpsc::UnboundedSender<DaemonCommand>,
}

impl DaemonDbus {
    pub fn new(sender: mpsc::UnboundedSender<DaemonCommand>) -> Self {
        Self { sender }
    }
}

#[interface(name = "org.neoguake.Daemon")]
impl DaemonDbus {
    async fn present(&self) {
        let _ = self.sender.send(DaemonCommand::Present);
    }

    async fn withdraw(&self) {
        let _ = self.sender.send(DaemonCommand::Withdraw);
    }

    async fn is_visible(&self) -> bool {
        let (tx, rx) = oneshot::channel();
        if self.sender.send(DaemonCommand::IsVisible(tx)).is_err() {
            return false;
        }
        rx.await.unwrap_or(false)
    }

    async fn run_command(&self, command: &str) {
        let _ = self
            .sender
            .send(DaemonCommand::RunCommand(command.to_string()));
    }

    async fn new_tab(&self, cwd: &str) {
        let dir = if cwd.is_empty() {
            None
        } else {
            Some(cwd.to_string())
        };
        let _ = self.sender.send(DaemonCommand::NewTab(dir));
    }

    async fn split(&self, direction: &str) -> zbus::fdo::Result<()> {
        let dir = match direction.to_ascii_lowercase().as_str() {
            "h" | "horizontal" => SplitDirection::Horizontal,
            "v" | "vertical" => SplitDirection::Vertical,
            other => {
                return Err(zbus::fdo::Error::InvalidArgs(format!(
                    "Invalid split direction '{other}'; expected 'horizontal' or 'vertical'"
                )));
            }
        };
        let _ = self.sender.send(DaemonCommand::Split(dir));
        Ok(())
    }

    async fn reload_config(&self) {
        let _ = self.sender.send(DaemonCommand::ReloadConfig);
    }

    async fn quit(&self) {
        let _ = self.sender.send(DaemonCommand::Quit);
    }
}
