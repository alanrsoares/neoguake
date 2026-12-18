use std::cell::RefCell;
use std::rc::Rc;

use gtk4::gdk::{Key, ModifierType};
use gtk4::glib;
use gtk4::prelude::*;
use libadwaita as adw;
use vte4::Terminal;
use vte4::prelude::*;

use crate::dbus_service::SplitDirection;
use crate::theme;

#[derive(Clone)]
pub struct NeoguakeWindow {
    window: adw::ApplicationWindow,
    tab_view: adw::TabView,
    active_terminal: Rc<RefCell<Option<Terminal>>>,
}

impl NeoguakeWindow {
    pub fn new(app: &adw::Application) -> Self {
        let tab_view = adw::TabView::new();
        tab_view.set_vexpand(true);
        tab_view.set_hexpand(true);

        let tab_bar = adw::TabBar::new();
        tab_bar.set_view(Some(&tab_view));
        tab_bar.set_autohide(true);
        tab_bar.set_expand_tabs(false);

        let new_tab_btn = gtk4::Button::from_icon_name("tab-new-symbolic");
        new_tab_btn.add_css_class("flat");
        new_tab_btn.set_tooltip_text(Some("New Tab (Ctrl+Shift+T)"));
        tab_bar.set_end_action_widget(Some(&new_tab_btn));

        let main_box = gtk4::Box::new(gtk4::Orientation::Vertical, 0);
        main_box.append(&tab_bar);
        main_box.append(&tab_view);

        let window = adw::ApplicationWindow::builder()
            .application(app)
            .title("Neoguake")
            .default_width(1200)
            .default_height(480)
            .content(&main_box)
            .decorated(false)
            .build();
        window.add_css_class("neoguake-window");

        // Never destroy the window on close request; just withdraw it so shells stay alive.
        window.connect_close_request(|win| {
            win.set_visible(false);
            glib::Propagation::Stop
        });

        let this = Self {
            window,
            tab_view,
            active_terminal: Rc::new(RefCell::new(None)),
        };

        // Wire the "+" button in the tab bar
        {
            let win = this.clone();
            new_tab_btn.connect_clicked(move |_| {
                win.create_tab(None);
            });
        }

        // Focus the terminal whenever the selected tab changes
        {
            let win = this.clone();
            this.tab_view.connect_selected_page_notify(move |tv| {
                if let Some(page) = tv.selected_page()
                    && let Some(term) = find_first_terminal(&page.child())
                {
                    *win.active_terminal.borrow_mut() = Some(term.clone());
                    term.grab_focus();
                }
            });
        }

        // Prevent closing the very last tab from leaving an empty window
        {
            let win = this.clone();
            this.tab_view.connect_close_page(move |tv, page| {
                if tv.n_pages() <= 1 {
                    tv.close_page_finish(page, true);
                    win.create_tab(None);
                    win.withdraw();
                } else {
                    tv.close_page_finish(page, true);
                }
                glib::Propagation::Stop
            });
        }

        this.install_shortcuts();
        this.create_tab(None);
        this
    }

    pub fn present(&self) {
        self.window.present();
        if let Some(term) = self.focused_terminal() {
            term.grab_focus();
        }
    }

    pub fn withdraw(&self) {
        self.window.set_visible(false);
    }

    pub fn is_visible(&self) -> bool {
        self.window.is_visible()
    }

    pub fn create_tab(&self, cwd: Option<&str>) {
        let effective_cwd = cwd
            .map(ToString::to_string)
            .or_else(|| self.focused_terminal().and_then(|t| terminal_cwd(&t)));

        let container = gtk4::Box::new(gtk4::Orientation::Vertical, 0);
        container.set_vexpand(true);
        container.set_hexpand(true);

        let terminal = self.spawn_terminal(effective_cwd.as_deref());
        container.append(&terminal);

        let page = self.tab_view.append(&container);
        page.set_title("Terminal");

        // Keep tab title synced with the terminal's OSC title
        let page_weak = page.downgrade();
        terminal.connect_window_title_changed(move |t| {
            if let Some(page) = page_weak.upgrade() {
                let title = t
                    .window_title()
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Terminal".to_string());
                page.set_title(&title);
            }
        });

        self.tab_view.set_selected_page(&page);
        *self.active_terminal.borrow_mut() = Some(terminal.clone());
        terminal.grab_focus();
    }

    pub fn split(&self, direction: SplitDirection) {
        let Some(current) = self.focused_terminal() else {
            return;
        };
        let Some(parent) = current.parent() else {
            return;
        };

        let cwd = terminal_cwd(&current);
        let orientation = match direction {
            SplitDirection::Horizontal => gtk4::Orientation::Horizontal,
            SplitDirection::Vertical => gtk4::Orientation::Vertical,
        };

        let new_term = self.spawn_terminal(cwd.as_deref());
        let paned = gtk4::Paned::new(orientation);
        paned.set_vexpand(true);
        paned.set_hexpand(true);
        paned.set_wide_handle(false);

        if let Some(box_parent) = parent.downcast_ref::<gtk4::Box>() {
            box_parent.remove(&current);
            paned.set_start_child(Some(&current));
            paned.set_end_child(Some(&new_term));
            box_parent.append(&paned);
        } else if let Some(paned_parent) = parent.downcast_ref::<gtk4::Paned>() {
            let is_start = paned_parent
                .start_child()
                .is_some_and(|c| c == current.clone().upcast::<gtk4::Widget>());
            if is_start {
                paned_parent.set_start_child(None::<&gtk4::Widget>);
                paned.set_start_child(Some(&current));
                paned.set_end_child(Some(&new_term));
                paned_parent.set_start_child(Some(&paned));
            } else {
                paned_parent.set_end_child(None::<&gtk4::Widget>);
                paned.set_start_child(Some(&current));
                paned.set_end_child(Some(&new_term));
                paned_parent.set_end_child(Some(&paned));
            }
        } else {
            return;
        }

        // Balance split 50/50 once allocated
        let paned_weak = paned.downgrade();
        glib::idle_add_local_once(move || {
            if let Some(p) = paned_weak.upgrade() {
                let total = match orientation {
                    gtk4::Orientation::Horizontal => p.width(),
                    gtk4::Orientation::Vertical => p.height(),
                    _ => 0,
                };
                if total > 0 {
                    p.set_position(total / 2);
                }
            }
        });

        *self.active_terminal.borrow_mut() = Some(new_term.clone());
        new_term.grab_focus();
    }

    pub fn close_terminal(&self, terminal: &Terminal) {
        let Some(parent) = terminal.parent() else {
            return;
        };

        // Case 1: Terminal is inside a split Paned — promote the sibling
        if let Some(paned) = parent.downcast_ref::<gtk4::Paned>() {
            let term_widget = terminal.clone().upcast::<gtk4::Widget>();
            let is_start = paned.start_child().is_some_and(|c| c == term_widget);
            let sibling = if is_start {
                paned.end_child()
            } else {
                paned.start_child()
            };

            paned.set_start_child(None::<&gtk4::Widget>);
            paned.set_end_child(None::<&gtk4::Widget>);

            if let (Some(grandparent), Some(sibling)) = (paned.parent(), sibling) {
                if let Some(gp_box) = grandparent.downcast_ref::<gtk4::Box>() {
                    gp_box.remove(paned);
                    gp_box.append(&sibling);
                } else if let Some(gp_paned) = grandparent.downcast_ref::<gtk4::Paned>() {
                    let paned_widget = paned.clone().upcast::<gtk4::Widget>();
                    if gp_paned.start_child().is_some_and(|c| c == paned_widget) {
                        gp_paned.set_start_child(Some(&sibling));
                    } else {
                        gp_paned.set_end_child(Some(&sibling));
                    }
                }
                if let Some(next_term) = find_first_terminal(&sibling) {
                    *self.active_terminal.borrow_mut() = Some(next_term.clone());
                    next_term.grab_focus();
                }
            }
            return;
        }

        // Case 2: Sole terminal in a tab — close the tab page
        if let Some(page) = self.find_page_containing(terminal) {
            self.tab_view.close_page(&page);
        }
    }

    pub fn run_command(&self, command: &str) {
        if let Some(term) = self.focused_terminal() {
            let line = format!("{command}\n");
            term.feed_child(line.as_bytes());
        }
    }

    fn spawn_terminal(&self, cwd: Option<&str>) -> Terminal {
        let terminal = Terminal::new();
        terminal.set_vexpand(true);
        terminal.set_hexpand(true);
        terminal.add_css_class("neoguake-terminal");
        theme::configure_terminal(&terminal);

        // Track focus so splits/shortcuts always act on the right pane
        let focus_ctrl = gtk4::EventControllerFocus::new();
        let active_ref = self.active_terminal.clone();
        let term_weak = terminal.downgrade();
        focus_ctrl.connect_enter(move |_| {
            if let Some(t) = term_weak.upgrade() {
                *active_ref.borrow_mut() = Some(t);
            }
        });
        terminal.add_controller(focus_ctrl);

        // Close pane/tab when child shell exits
        let win_clone = self.clone();
        terminal.connect_child_exited(move |term, _status| {
            win_clone.close_terminal(term);
        });

        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());
        let env: Vec<String> = std::env::vars()
            .filter(|(k, _)| k != "TERM")
            .map(|(k, v)| format!("{k}={v}"))
            .chain(std::iter::once("TERM=xterm-256color".to_string()))
            .collect();
        let env_refs: Vec<&str> = env.iter().map(String::as_str).collect();

        terminal.spawn_async(
            vte4::PtyFlags::DEFAULT,
            cwd,
            &[&shell],
            &env_refs,
            glib::SpawnFlags::DEFAULT,
            || {},
            -1,
            None::<&gtk4::gio::Cancellable>,
            |res| {
                if let Err(err) = res {
                    eprintln!("Neoguake: failed to spawn shell: {err}");
                }
            },
        );

        terminal
    }

    fn focused_terminal(&self) -> Option<Terminal> {
        if let Some(ref term) = *self.active_terminal.borrow()
            && term.parent().is_some()
        {
            return Some(term.clone());
        }
        self.tab_view
            .selected_page()
            .and_then(|p| find_first_terminal(&p.child()))
    }

    fn find_page_containing(&self, terminal: &Terminal) -> Option<adw::TabPage> {
        let mut ancestor: Option<gtk4::Widget> = Some(terminal.clone().upcast());
        while let Some(w) = ancestor {
            for i in 0..self.tab_view.n_pages() {
                let page = self.tab_view.nth_page(i);
                if page.child() == w {
                    return Some(page);
                }
            }
            ancestor = w.parent();
        }
        None
    }

    fn install_shortcuts(&self) {
        let key_ctrl = gtk4::EventControllerKey::new();
        key_ctrl.set_propagation_phase(gtk4::PropagationPhase::Capture);

        let win = self.clone();
        key_ctrl.connect_key_pressed(move |_, key, _keycode, mods| {
            let ctrl = mods.contains(ModifierType::CONTROL_MASK);
            let shift = mods.contains(ModifierType::SHIFT_MASK);
            let alt = mods.contains(ModifierType::ALT_MASK);

            if ctrl && shift {
                match key {
                    Key::C | Key::c => {
                        if let Some(t) = win.focused_terminal() {
                            t.copy_clipboard_format(vte4::Format::Text);
                        }
                        return glib::Propagation::Stop;
                    }
                    Key::V | Key::v => {
                        if let Some(t) = win.focused_terminal() {
                            t.paste_clipboard();
                        }
                        return glib::Propagation::Stop;
                    }
                    Key::T | Key::t => {
                        win.create_tab(None);
                        return glib::Propagation::Stop;
                    }
                    Key::W | Key::w => {
                        if let Some(t) = win.focused_terminal() {
                            win.close_terminal(&t);
                        }
                        return glib::Propagation::Stop;
                    }
                    Key::O | Key::o => {
                        win.split(SplitDirection::Horizontal);
                        return glib::Propagation::Stop;
                    }
                    Key::E | Key::e => {
                        win.split(SplitDirection::Vertical);
                        return glib::Propagation::Stop;
                    }
                    _ => {}
                }
            }

            if ctrl && !alt {
                match key {
                    Key::Page_Up => {
                        win.select_relative_tab(-1);
                        return glib::Propagation::Stop;
                    }
                    Key::Page_Down => {
                        win.select_relative_tab(1);
                        return glib::Propagation::Stop;
                    }
                    Key::plus | Key::equal | Key::KP_Add => {
                        win.adjust_zoom(0.1);
                        return glib::Propagation::Stop;
                    }
                    Key::minus | Key::KP_Subtract => {
                        win.adjust_zoom(-0.1);
                        return glib::Propagation::Stop;
                    }
                    Key::_0 | Key::KP_0 => {
                        if let Some(t) = win.focused_terminal() {
                            t.set_font_scale(1.0);
                        }
                        return glib::Propagation::Stop;
                    }
                    _ => {}
                }
            }

            if alt && !ctrl && !shift {
                if let Some(idx) = digit_key_index(key)
                    && idx < win.tab_view.n_pages()
                {
                    let page = win.tab_view.nth_page(idx);
                    win.tab_view.set_selected_page(&page);
                    return glib::Propagation::Stop;
                }
                let dir = match key {
                    Key::Left => Some(gtk4::DirectionType::Left),
                    Key::Right => Some(gtk4::DirectionType::Right),
                    Key::Up => Some(gtk4::DirectionType::Up),
                    Key::Down => Some(gtk4::DirectionType::Down),
                    _ => None,
                };
                if let Some(d) = dir {
                    win.window.child_focus(d);
                    return glib::Propagation::Stop;
                }
            }

            glib::Propagation::Proceed
        });

        self.window.add_controller(key_ctrl);
    }

    fn select_relative_tab(&self, delta: i32) {
        let count = self.tab_view.n_pages();
        if count <= 1 {
            return;
        }
        let Some(current) = self.tab_view.selected_page() else {
            return;
        };
        let idx = self.tab_view.page_position(&current);
        let next = (idx + delta).rem_euclid(count);
        let page = self.tab_view.nth_page(next);
        self.tab_view.set_selected_page(&page);
    }

    fn adjust_zoom(&self, delta: f64) {
        if let Some(t) = self.focused_terminal() {
            let next = (t.font_scale() + delta).clamp(0.5, 3.0);
            t.set_font_scale(next);
        }
    }
}

fn digit_key_index(key: Key) -> Option<i32> {
    match key {
        Key::_1 => Some(0),
        Key::_2 => Some(1),
        Key::_3 => Some(2),
        Key::_4 => Some(3),
        Key::_5 => Some(4),
        Key::_6 => Some(5),
        Key::_7 => Some(6),
        Key::_8 => Some(7),
        Key::_9 => Some(8),
        _ => None,
    }
}

fn terminal_cwd(terminal: &Terminal) -> Option<String> {
    let uri = terminal.current_directory_uri()?;
    glib::filename_from_uri(&uri)
        .ok()
        .and_then(|(path, _)| path.to_str().map(ToString::to_string))
}

fn find_first_terminal(widget: &gtk4::Widget) -> Option<Terminal> {
    if let Some(term) = widget.downcast_ref::<Terminal>() {
        return Some(term.clone());
    }
    let mut child = widget.first_child();
    while let Some(c) = child {
        if let Some(found) = find_first_terminal(&c) {
            return Some(found);
        }
        child = c.next_sibling();
    }
    None
}
