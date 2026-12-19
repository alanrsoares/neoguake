use std::cell::RefCell;
use std::rc::Rc;

use clap::Parser;
use gtk4::glib;
use gtk4::prelude::*;
use libadwaita as adw;

mod config;
mod dbus_service;
mod theme;
mod window;

use dbus_service::{DaemonCommand, DaemonDbus};
use window::NeoguakeWindow;

#[derive(Parser, Debug)]
#[command(name = "neoguake-daemon", about = "Neoguake background terminal daemon")]
struct Args {
    /// Start hidden in the background (used by D-Bus activation / systemd)
    #[arg(long)]
    hidden: bool,
}

fn main() -> glib::ExitCode {
    let args = Args::parse();

    // Unique application ensures only one daemon instance runs per user session.
    // Uses org.neoguake.Terminal so it never collides with our zbus service org.neoguake.Daemon.
    let app = adw::Application::builder()
        .application_id("org.neoguake.Terminal")
        .build();

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<DaemonCommand>();
    let dbus_tx = Rc::new(RefCell::new(Some(tx)));
    let window_slot: Rc<RefCell<Option<NeoguakeWindow>>> = Rc::new(RefCell::new(None));
    let hold_guard: Rc<RefCell<Option<gtk4::gio::ApplicationHoldGuard>>> =
        Rc::new(RefCell::new(None));

    // Ensure the GTK window exists on startup, keep the daemon alive while hidden,
    // and only claim org.neoguake.Daemon on the primary instance after the window is ready.
    {
        let window_slot = window_slot.clone();
        let hold_guard = hold_guard.clone();
        let dbus_tx = dbus_tx.clone();
        app.connect_startup(move |app| {
            load_css();
            *hold_guard.borrow_mut() = Some(app.hold());
            let win = NeoguakeWindow::new(app);
            *window_slot.borrow_mut() = Some(win);

            if let Some(tx) = dbus_tx.borrow_mut().take() {
                std::thread::spawn(move || {
                    let rt = tokio::runtime::Builder::new_current_thread()
                        .enable_all()
                        .build()
                        .expect("failed to create tokio runtime");

                    rt.block_on(async move {
                        let service = DaemonDbus::new(tx);
                        match zbus::connection::Builder::session()
                            .and_then(|b| b.name("org.neoguake.Daemon"))
                            .and_then(|b| b.serve_at("/org/neoguake/Daemon", service))
                        {
                            Ok(builder) => match builder.build().await {
                                Ok(_conn) => {
                                    eprintln!("Neoguake daemon: listening on org.neoguake.Daemon");
                                    std::future::pending::<()>().await;
                                }
                                Err(e) => {
                                    eprintln!("Neoguake daemon: failed to acquire D-Bus name: {e}")
                                }
                            },
                            Err(e) => eprintln!("Neoguake daemon: D-Bus setup error: {e}"),
                        }
                    });
                });
            }
        });
    }

    // Direct invocation shows the window unless `--hidden` was passed
    {
        let window_slot = window_slot.clone();
        let start_hidden = args.hidden;
        app.connect_activate(move |_| {
            if !start_hidden
                && let Some(ref win) = *window_slot.borrow()
            {
                win.present();
            }
        });
    }

    // Dispatch D-Bus commands onto the GTK main thread
    {
        let window_slot = window_slot.clone();
        let hold_guard = hold_guard.clone();
        let app_weak = app.downgrade();
        glib::MainContext::default().spawn_local(async move {
            while let Some(cmd) = rx.recv().await {
                match cmd {
                    DaemonCommand::Present => {
                        if let Some(ref win) = *window_slot.borrow() {
                            win.present();
                        }
                    }
                    DaemonCommand::Withdraw => {
                        if let Some(ref win) = *window_slot.borrow() {
                            win.withdraw();
                        }
                    }
                    DaemonCommand::IsVisible(reply) => {
                        let visible = window_slot
                            .borrow()
                            .as_ref()
                            .is_some_and(NeoguakeWindow::is_visible);
                        let _ = reply.send(visible);
                    }
                    DaemonCommand::RunCommand(command) => {
                        if let Some(ref win) = *window_slot.borrow() {
                            win.run_command(&command);
                        }
                    }
                    DaemonCommand::NewTab(cwd) => {
                        if let Some(ref win) = *window_slot.borrow() {
                            win.create_tab(cwd.as_deref());
                        }
                    }
                    DaemonCommand::Split(dir) => {
                        if let Some(ref win) = *window_slot.borrow() {
                            win.split(dir);
                        }
                    }
                    DaemonCommand::ReloadConfig => {
                        if let Some(ref win) = *window_slot.borrow() {
                            win.reload_config();
                        }
                    }
                    DaemonCommand::Quit => {
                        *hold_guard.borrow_mut() = None;
                        if let Some(app) = app_weak.upgrade() {
                            app.quit();
                        }
                        break;
                    }
                }
            }
        });
    }

    // Pass empty argv to GTK since clap already parsed CLI flags
    app.run_with_args::<&str>(&[])
}

fn load_css() {
    let provider = gtk4::CssProvider::new();
    provider.load_from_string(include_str!("../resources/style.css"));
    if let Some(display) = gtk4::gdk::Display::default() {
        gtk4::style_context_add_provider_for_display(
            &display,
            &provider,
            gtk4::STYLE_PROVIDER_PRIORITY_APPLICATION,
        );
    }
}
