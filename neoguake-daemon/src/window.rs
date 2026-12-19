use std::cell::RefCell;
use std::rc::Rc;

use gtk4::gdk::{Cursor, Key, ModifierType, Rectangle};
use gtk4::gio;
use gtk4::glib;
use gtk4::prelude::*;
use libadwaita as adw;
use libadwaita::prelude::*;
use vte4::Terminal;
use vte4::prelude::*;

use crate::config::Config;
use crate::dbus_service::SplitDirection;
use crate::theme;

const PCRE2_CASELESS: u32 = 0x0000_0008;
const PCRE2_MULTILINE: u32 = 0x0000_0400;
const URL_PATTERN: &str = r#"(https?|ftp|file)://[^\s<>"'`\)\]]+"#;

type TabFocusHistory = Rc<RefCell<Vec<(glib::WeakRef<adw::TabPage>, glib::WeakRef<Terminal>)>>>;

#[derive(Clone)]
pub struct NeoguakeWindow {
    window: adw::ApplicationWindow,
    tab_view: adw::TabView,
    search_bar: gtk4::SearchBar,
    search_entry: gtk4::SearchEntry,
    active_terminal: Rc<RefCell<Option<Terminal>>>,
    last_tab_terminal: TabFocusHistory,
    config: Rc<RefCell<Config>>,
}

impl NeoguakeWindow {
    pub fn new(app: &adw::Application) -> Self {
        let config = Rc::new(RefCell::new(Config::load()));

        let tab_view = adw::TabView::new();
        tab_view.set_vexpand(true);
        tab_view.set_hexpand(true);

        let tab_bar = adw::TabBar::new();
        tab_bar.set_view(Some(&tab_view));
        tab_bar.set_autohide(false);
        tab_bar.set_expand_tabs(false);

        let new_tab_btn = gtk4::Button::from_icon_name("tab-new-symbolic");
        new_tab_btn.add_css_class("flat");
        new_tab_btn.set_tooltip_text(Some("New Tab (Ctrl+Shift+T)"));

        let split_btn = gtk4::Button::from_icon_name("view-dual-symbolic");
        split_btn.add_css_class("flat");
        split_btn.set_action_name(Some("term.split-horizontal"));
        split_btn.set_tooltip_text(Some("Split Horizontal (Ctrl+Shift+O)"));

        let search_btn = gtk4::Button::from_icon_name("system-search-symbolic");
        search_btn.add_css_class("flat");
        search_btn.set_action_name(Some("term.search"));
        search_btn.set_tooltip_text(Some("Search Scrollback (Ctrl+Shift+F)"));

        let hide_btn = gtk4::Button::from_icon_name("window-close-symbolic");
        hide_btn.add_css_class("flat");
        hide_btn.set_tooltip_text(Some("Hide Neoguake"));

        let controls_box = gtk4::Box::new(gtk4::Orientation::Horizontal, 2);
        controls_box.append(&new_tab_btn);
        controls_box.append(&split_btn);
        controls_box.append(&search_btn);
        controls_box.append(&hide_btn);
        tab_bar.set_end_action_widget(Some(&controls_box));

        // Floating inline search overlay (Ghostty / modern terminal style)
        let search_entry = gtk4::SearchEntry::new();
        search_entry.set_placeholder_text(Some("Search scrollback…"));
        search_entry.set_width_chars(28);

        let prev_btn = gtk4::Button::from_icon_name("go-up-symbolic");
        prev_btn.add_css_class("flat");
        prev_btn.set_tooltip_text(Some("Previous Match (Enter)"));

        let next_btn = gtk4::Button::from_icon_name("go-down-symbolic");
        next_btn.add_css_class("flat");
        next_btn.set_tooltip_text(Some("Next Match (Shift+Enter)"));

        let close_search_btn = gtk4::Button::from_icon_name("window-close-symbolic");
        close_search_btn.add_css_class("flat");
        close_search_btn.set_tooltip_text(Some("Close Search (Escape)"));

        let search_box = gtk4::Box::new(gtk4::Orientation::Horizontal, 4);
        search_box.add_css_class("neoguake-search-box");
        search_box.append(&search_entry);
        search_box.append(&prev_btn);
        search_box.append(&next_btn);
        search_box.append(&close_search_btn);

        let search_bar = gtk4::SearchBar::builder()
            .child(&search_box)
            .search_mode_enabled(false)
            .show_close_button(false)
            .halign(gtk4::Align::End)
            .valign(gtk4::Align::Start)
            .build();
        search_bar.connect_entry(&search_entry);

        let overlay = gtk4::Overlay::new();
        overlay.set_vexpand(true);
        overlay.set_hexpand(true);
        overlay.set_child(Some(&tab_view));
        overlay.add_overlay(&search_bar);

        let main_box = gtk4::Box::new(gtk4::Orientation::Vertical, 0);
        main_box.append(&tab_bar);
        main_box.append(&overlay);

        let window = adw::ApplicationWindow::builder()
            .application(app)
            .title("Neoguake")
            .default_width(1200)
            .default_height(480)
            .content(&main_box)
            .decorated(false)
            .build();
        window.add_css_class("neoguake-window");

        let this = Self {
            window,
            tab_view,
            search_bar,
            search_entry,
            active_terminal: Rc::new(RefCell::new(None)),
            last_tab_terminal: Rc::new(RefCell::new(Vec::new())),
            config,
        };

        // Never destroy the window on close request; just withdraw it so shells stay alive.
        {
            let win = this.clone();
            this.window.connect_close_request(move |_| {
                win.withdraw();
                glib::Propagation::Stop
            });
        }

        this.install_actions();
        this.wire_search(&prev_btn, &next_btn, &close_search_btn);

        // Wire the "+" and hide buttons in the tab bar
        {
            let win = this.clone();
            new_tab_btn.connect_clicked(move |_| {
                win.create_tab(None);
            });
        }
        {
            let win = this.clone();
            hide_btn.connect_clicked(move |_| {
                win.withdraw();
            });
        }

        // Focus the terminal whenever the selected tab changes
        {
            let win = this.clone();
            this.tab_view.connect_selected_page_notify(move |tv| {
                if let Some(page) = tv.selected_page()
                    && let Some(term) = win
                        .last_terminal_for_page(&page)
                        .or_else(|| find_first_terminal(&page.child()))
                {
                    win.record_active_terminal(&term);
                    win.update_split_dimming();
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
        self.clear_all_search();
        self.search_bar.set_search_mode(false);
        self.window.set_visible(false);
    }

    pub fn is_visible(&self) -> bool {
        self.window.is_visible()
    }

    pub fn reload_config(&self) {
        let new_cfg = Config::load();
        *self.config.borrow_mut() = new_cfg.clone();

        for i in 0..self.tab_view.n_pages() {
            let page = self.tab_view.nth_page(i);
            let mut terms = Vec::new();
            collect_terminals(&page.child(), &mut terms);
            for term in terms {
                theme::configure_terminal(&term, &new_cfg);
            }
        }
        self.update_split_dimming();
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

        // Keep tab title synced with the terminal's OSC title (unless manually pinned)
        let page_weak = page.downgrade();
        terminal.connect_termprop_changed(Some("xterm.title"), move |t, _| {
            if let Some(page) = page_weak.upgrade() {
                if page.keyword().is_some_and(|k| k == "pinned") {
                    return;
                }
                let title = t
                    .termprop_string("xterm.title")
                    .0
                    .map(|s| s.to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| "Terminal".to_string());
                page.set_title(&title);
            }
        });

        self.tab_view.set_selected_page(&page);
        self.record_active_terminal(&terminal);
        self.update_split_dimming();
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

        // Balance split 50/50 once allocated on a frame tick
        paned.add_tick_callback(move |p, _| {
            let total = match orientation {
                gtk4::Orientation::Horizontal => p.width(),
                gtk4::Orientation::Vertical => p.height(),
                _ => 0,
            };
            if total > 0 {
                p.set_position(total / 2);
                return glib::ControlFlow::Break;
            }
            glib::ControlFlow::Continue
        });

        self.record_active_terminal(&new_term);
        self.update_split_dimming();
        new_term.grab_focus();
    }

    pub fn close_terminal(&self, terminal: &Terminal) {
        let Some(parent) = terminal.parent() else {
            return;
        };
        let was_active = self.focused_terminal().is_some_and(|t| &t == terminal);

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
                if was_active
                    && let Some(next_term) = find_first_terminal(&sibling)
                {
                    self.record_active_terminal(&next_term);
                    next_term.grab_focus();
                }
                self.update_split_dimming();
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

        {
            let cfg = self.config.borrow();
            theme::configure_terminal(&terminal, &cfg);
        }

        // Register clickable URL matcher
        if let Ok(regex) = vte4::Regex::for_match(URL_PATTERN, PCRE2_MULTILINE) {
            let tag = terminal.match_add_regex(&regex, 0);
            terminal.match_set_cursor_name(tag, "pointer");
        }

        // Track focus so splits/shortcuts and unfocused-split dimming stay in sync
        {
            let focus_ctrl = gtk4::EventControllerFocus::new();
            let win = self.clone();
            let term_weak = terminal.downgrade();
            focus_ctrl.connect_enter(move |_| {
                if let Some(t) = term_weak.upgrade() {
                    win.record_active_terminal(&t);
                    win.update_split_dimming();
                }
            });
            terminal.add_controller(focus_ctrl);
        }

        // Hide mouse cursor while typing, restore on pointer motion (Ghostty style)
        {
            let key_hide = gtk4::EventControllerKey::new();
            let cfg_ref = self.config.clone();
            let term_weak = terminal.downgrade();
            key_hide.connect_key_pressed(move |_, _, _, _| {
                if cfg_ref.borrow().hide_mouse_while_typing
                    && let Some(t) = term_weak.upgrade()
                    && let Some(blank) = Cursor::from_name("none", None)
                {
                    t.set_cursor(Some(&blank));
                }
                glib::Propagation::Proceed
            });
            terminal.add_controller(key_hide);

            let motion_ctrl = gtk4::EventControllerMotion::new();
            let term_weak = terminal.downgrade();
            motion_ctrl.connect_motion(move |_, _, _| {
                if let Some(t) = term_weak.upgrade() {
                    t.set_cursor(None);
                }
            });
            terminal.add_controller(motion_ctrl);
        }

        // Ctrl+Click to open OSC 8 hyperlinks or matched URLs
        {
            let click = gtk4::GestureClick::new();
            click.set_button(1);
            click.set_propagation_phase(gtk4::PropagationPhase::Capture);
            let term_weak = terminal.downgrade();
            click.connect_pressed(move |gesture, _n, x, y| {
                let state = gesture.current_event_state();
                if !state.contains(ModifierType::CONTROL_MASK) {
                    return;
                }
                let Some(t) = term_weak.upgrade() else {
                    return;
                };
                let uri = t
                    .check_hyperlink_at(x, y)
                    .map(|s| s.to_string())
                    .or_else(|| {
                        t.check_match_at(x, y)
                            .0
                            .map(|s| trim_url_trailing_punctuation(&s).to_string())
                    });
                if let Some(uri) = uri {
                    if let Err(err) =
                        gio::AppInfo::launch_default_for_uri(&uri, None::<&gio::AppLaunchContext>)
                    {
                        eprintln!("Neoguake: failed to open URI '{uri}': {err}");
                    }
                    gesture.set_state(gtk4::EventSequenceState::Claimed);
                }
            });
            terminal.add_controller(click);
        }

        // Right-click context menu
        {
            let right_click = gtk4::GestureClick::new();
            right_click.set_button(3);
            let win = self.clone();
            let term_weak = terminal.downgrade();
            right_click.connect_pressed(move |gesture, _n, x, y| {
                let Some(t) = term_weak.upgrade() else {
                    return;
                };
                win.record_active_terminal(&t);
                t.grab_focus();
                show_context_menu(&t, x, y);
                gesture.set_state(gtk4::EventSequenceState::Claimed);
            });
            terminal.add_controller(right_click);
        }

        // Close pane/tab when child shell exits
        {
            let win_clone = self.clone();
            terminal.connect_child_exited(move |term, _status| {
                win_clone.close_terminal(term);
            });
        }

        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".to_string());
        let env: Vec<String> = std::env::vars()
            .filter(|(k, _)| k != "TERM")
            .map(|(k, v)| format!("{k}={v}"))
            .chain(std::iter::once("TERM=xterm-256color".to_string()))
            .collect();
        let env_refs: Vec<&str> = env.iter().map(String::as_str).collect();

        let valid_cwd = cwd.filter(|d| std::path::Path::new(d).is_dir());

        terminal.spawn_async(
            vte4::PtyFlags::DEFAULT,
            valid_cwd,
            &[&shell],
            &env_refs,
            glib::SpawnFlags::DEFAULT,
            || {},
            -1,
            None::<&gio::Cancellable>,
            |res| {
                if let Err(err) = res {
                    eprintln!("Neoguake: failed to spawn shell: {err}");
                }
            },
        );

        terminal
    }

    fn update_split_dimming(&self) {
        let Some(page) = self.tab_view.selected_page() else {
            return;
        };
        let mut terms = Vec::new();
        collect_terminals(&page.child(), &mut terms);

        if terms.len() <= 1 {
            for t in terms {
                t.set_opacity(1.0);
            }
            return;
        }

        let focused = self.focused_terminal();
        let dim = self.config.borrow().unfocused_split_opacity;
        for t in terms {
            let is_focused = focused.as_ref().is_some_and(|f| f == &t);
            t.set_opacity(if is_focused { 1.0 } else { dim });
        }
    }

    fn install_actions(&self) {
        let group = gio::SimpleActionGroup::new();

        let add = |name: &str, f: Box<dyn Fn()>| {
            let action = gio::SimpleAction::new(name, None);
            action.connect_activate(move |_, _| f());
            group.add_action(&action);
        };

        let win = self.clone();
        add(
            "copy",
            Box::new(move || {
                if let Some(t) = win.focused_terminal() {
                    t.copy_clipboard_format(vte4::Format::Text);
                }
            }),
        );

        let win = self.clone();
        add(
            "paste",
            Box::new(move || {
                if let Some(t) = win.focused_terminal() {
                    t.paste_clipboard();
                }
            }),
        );

        let win = self.clone();
        add(
            "split-horizontal",
            Box::new(move || win.split(SplitDirection::Horizontal)),
        );

        let win = self.clone();
        add(
            "split-vertical",
            Box::new(move || win.split(SplitDirection::Vertical)),
        );

        let win = self.clone();
        add("new-tab", Box::new(move || win.create_tab(None)));

        let win = self.clone();
        add(
            "clear",
            Box::new(move || {
                if let Some(t) = win.focused_terminal() {
                    t.reset(true, true);
                }
            }),
        );

        let win = self.clone();
        add("search", Box::new(move || win.open_search()));

        let win = self.clone();
        add("rename-tab", Box::new(move || win.open_rename_dialog()));

        self.window.insert_action_group("term", Some(&group));
    }

    fn wire_search(
        &self,
        prev_btn: &gtk4::Button,
        next_btn: &gtk4::Button,
        close_btn: &gtk4::Button,
    ) {
        let win = self.clone();
        self.search_entry.connect_search_changed(move |entry| {
            win.apply_search_query(&entry.text());
        });

        let win = self.clone();
        self.search_entry.connect_activate(move |_| {
            if let Some(t) = win.focused_terminal() {
                t.search_find_previous();
            }
        });

        let win = self.clone();
        prev_btn.connect_clicked(move |_| {
            if let Some(t) = win.focused_terminal() {
                t.search_find_previous();
            }
        });

        let win = self.clone();
        next_btn.connect_clicked(move |_| {
            if let Some(t) = win.focused_terminal() {
                t.search_find_next();
            }
        });

        let win = self.clone();
        close_btn.connect_clicked(move |_| {
            win.close_search();
        });

        // Shift+Enter -> next match, Escape -> close search bar
        let key_ctrl = gtk4::EventControllerKey::new();
        let win = self.clone();
        key_ctrl.connect_key_pressed(move |_, key, _, mods| {
            if key == Key::Escape {
                win.close_search();
                return glib::Propagation::Stop;
            }
            if (key == Key::Return || key == Key::KP_Enter)
                && mods.contains(ModifierType::SHIFT_MASK)
            {
                if let Some(t) = win.focused_terminal() {
                    t.search_find_next();
                }
                return glib::Propagation::Stop;
            }
            glib::Propagation::Proceed
        });
        self.search_entry.add_controller(key_ctrl);
    }

    fn open_search(&self) {
        self.search_bar.set_search_mode(true);
        self.search_entry.grab_focus();
        self.search_entry.select_region(0, -1);
    }

    fn close_search(&self) {
        self.clear_all_search();
        self.search_bar.set_search_mode(false);
        if let Some(t) = self.focused_terminal() {
            t.grab_focus();
        }
    }

    fn clear_all_search(&self) {
        for i in 0..self.tab_view.n_pages() {
            let page = self.tab_view.nth_page(i);
            let mut terms = Vec::new();
            collect_terminals(&page.child(), &mut terms);
            for t in terms {
                t.search_set_regex(None, 0);
            }
        }
    }

    fn apply_search_query(&self, query: &str) {
        let Some(t) = self.focused_terminal() else {
            return;
        };
        if query.is_empty() {
            t.search_set_regex(None, 0);
            return;
        }
        let escaped = glib::Regex::escape_string(query);
        if let Ok(re) = vte4::Regex::for_search(&escaped, PCRE2_MULTILINE | PCRE2_CASELESS) {
            t.search_set_regex(Some(&re), 0);
            t.search_set_wrap_around(true);
            t.search_find_previous();
        }
    }

    fn open_rename_dialog(&self) {
        let Some(page) = self.tab_view.selected_page() else {
            return;
        };
        let entry = gtk4::Entry::builder()
            .text(page.title())
            .activates_default(true)
            .build();

        let dialog = adw::AlertDialog::builder()
            .heading("Rename Tab")
            .extra_child(&entry)
            .build();
        dialog.add_response("cancel", "Cancel");
        dialog.add_response("rename", "Rename");
        dialog.set_default_response(Some("rename"));
        dialog.set_response_appearance("rename", adw::ResponseAppearance::Suggested);

        let page_weak = page.downgrade();
        let entry_ref = entry.clone();
        let win = self.clone();
        dialog.connect_response(None, move |_, resp| {
            if resp == "rename"
                && let Some(p) = page_weak.upgrade()
            {
                let text = entry_ref.text().trim().to_string();
                if text.is_empty() {
                    p.set_keyword("");
                } else {
                    p.set_title(&text);
                    p.set_keyword("pinned");
                }
            }
            if let Some(t) = win.focused_terminal() {
                t.grab_focus();
            }
        });

        dialog.present(Some(&self.window));
        entry.grab_focus();
        entry.select_region(0, -1);
    }

    fn record_active_terminal(&self, terminal: &Terminal) {
        *self.active_terminal.borrow_mut() = Some(terminal.clone());
        let Some(page) = self.find_page_containing(terminal) else {
            return;
        };
        let mut entries = self.last_tab_terminal.borrow_mut();
        entries.retain(|(p, t)| p.upgrade().is_some() && t.upgrade().is_some());
        if let Some((_, slot)) = entries
            .iter_mut()
            .find(|(p, _)| p.upgrade().is_some_and(|existing| existing == page))
        {
            slot.set(Some(terminal));
        } else {
            let page_weak = page.downgrade();
            let term_weak = terminal.downgrade();
            entries.push((page_weak, term_weak));
        }
    }

    fn last_terminal_for_page(&self, page: &adw::TabPage) -> Option<Terminal> {
        let entries = self.last_tab_terminal.borrow();
        let (_, term_weak) = entries
            .iter()
            .find(|(p, _)| p.upgrade().is_some_and(|existing| existing == *page))?;
        let term = term_weak.upgrade()?;
        if term.parent().is_some() && self.find_page_containing(&term).is_some_and(|p| p == *page) {
            Some(term)
        } else {
            None
        }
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
                    Key::F | Key::f => {
                        win.open_search();
                        return glib::Propagation::Stop;
                    }
                    Key::K | Key::k => {
                        if let Some(t) = win.focused_terminal() {
                            t.reset(true, true);
                        }
                        return glib::Propagation::Stop;
                    }
                    Key::R | Key::r => {
                        win.open_rename_dialog();
                        return glib::Propagation::Stop;
                    }
                    Key::comma | Key::less => {
                        win.reload_config();
                        return glib::Propagation::Stop;
                    }
                    Key::Up => {
                        adjust_shell_height(-5);
                        return glib::Propagation::Stop;
                    }
                    Key::Down => {
                        adjust_shell_height(5);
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
                    if let Some(page) = win.tab_view.selected_page() {
                        page.child().child_focus(d);
                    }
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

fn show_context_menu(terminal: &Terminal, x: f64, y: f64) {
    let menu = gio::Menu::new();

    let clip_section = gio::Menu::new();
    clip_section.append(Some("Copy"), Some("term.copy"));
    clip_section.append(Some("Paste"), Some("term.paste"));
    menu.append_section(None, &clip_section);

    let split_section = gio::Menu::new();
    split_section.append(Some("Split Horizontal"), Some("term.split-horizontal"));
    split_section.append(Some("Split Vertical"), Some("term.split-vertical"));
    split_section.append(Some("New Tab"), Some("term.new-tab"));
    split_section.append(Some("Rename Tab…"), Some("term.rename-tab"));
    menu.append_section(None, &split_section);

    let util_section = gio::Menu::new();
    util_section.append(Some("Search Scrollback"), Some("term.search"));
    util_section.append(Some("Clear Scrollback"), Some("term.clear"));
    menu.append_section(None, &util_section);

    let popover = gtk4::PopoverMenu::from_model(Some(&menu));
    popover.set_parent(terminal);
    popover.set_has_arrow(false);
    popover.set_pointing_to(Some(&Rectangle::new(x as i32, y as i32, 1, 1)));
    popover.connect_closed(|p| {
        // Defer unparenting until after GtkModelButton finishes activating term.* actions.
        let popover_weak = p.downgrade();
        glib::idle_add_local_once(move || {
            if let Some(popover) = popover_weak.upgrade()
                && popover.parent().is_some()
            {
                popover.unparent();
            }
        });
    });
    popover.popup();
}

fn adjust_shell_height(delta: i32) {
    gio::bus_get(
        gio::BusType::Session,
        None::<&gio::Cancellable>,
        move |res| {
            if let Ok(conn) = res {
                conn.call(
                    Some("org.neoguake.Shell"),
                    "/org/neoguake/Shell",
                    "org.neoguake.Shell",
                    "AdjustHeight",
                    Some(&(delta,).to_variant()),
                    None,
                    gio::DBusCallFlags::NONE,
                    2000,
                    None::<&gio::Cancellable>,
                    |_| {},
                );
            }
        },
    );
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

fn trim_url_trailing_punctuation(url: &str) -> &str {
    url.trim_end_matches(['.', ',', ';', ':'])
}

fn terminal_cwd(terminal: &Terminal) -> Option<String> {
    // vte.cwd is a URI termprop, not a string; vte4 0.10 omits ref_termprop_uri bindings.
    #[allow(deprecated)]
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

fn collect_terminals(widget: &gtk4::Widget, out: &mut Vec<Terminal>) {
    if let Some(term) = widget.downcast_ref::<Terminal>() {
        out.push(term.clone());
        return;
    }
    let mut child = widget.first_child();
    while let Some(c) = child {
        collect_terminals(&c, out);
        child = c.next_sibling();
    }
}

#[cfg(test)]
mod tests {
    use super::trim_url_trailing_punctuation;

    #[test]
    fn trims_sentence_punctuation_from_urls() {
        assert_eq!(
            trim_url_trailing_punctuation("https://example.com/a."),
            "https://example.com/a"
        );
        assert_eq!(
            trim_url_trailing_punctuation("https://example.com:8080/b,;"),
            "https://example.com:8080/b"
        );
        assert_eq!(
            trim_url_trailing_punctuation("https://example.com/c:"),
            "https://example.com/c"
        );
        assert_eq!(
            trim_url_trailing_punctuation("https://example.com/path"),
            "https://example.com/path"
        );
    }
}
