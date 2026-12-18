use gtk4::gdk::RGBA;
use gtk4::pango;
use vte4::prelude::*;

pub const DEFAULT_FONT: &str = "Monospace 11";
pub const DEFAULT_SCROLLBACK_LINES: i64 = 10_000;
pub const BACKGROUND_ALPHA: f32 = 0.92;

fn rgba(r: u8, g: u8, b: u8, a: f32) -> RGBA {
    RGBA::new(
        f32::from(r) / 255.0,
        f32::from(g) / 255.0,
        f32::from(b) / 255.0,
        a,
    )
}

/// Apply Catppuccin Mocha theme and ergonomic defaults to a VTE4 terminal.
pub fn configure_terminal(terminal: &vte4::Terminal) {
    let fg = rgba(0xcd, 0xd6, 0xf4, 1.0); // Text
    let bg = rgba(0x1e, 0x1e, 0x2e, BACKGROUND_ALPHA); // Base (semi-transparent)
    let cursor = rgba(0xf5, 0xe0, 0xdc, 1.0); // Rosewater
    let cursor_fg = rgba(0x1e, 0x1e, 0x2e, 1.0);
    let highlight_bg = rgba(0x45, 0x47, 0x5a, 1.0); // Surface1

    let palette = [
        // Normal 0-7
        rgba(0x45, 0x47, 0x5a, 1.0), // Surface1 (black)
        rgba(0xf3, 0x8b, 0xa8, 1.0), // Red
        rgba(0xa6, 0xe3, 0xa1, 1.0), // Green
        rgba(0xf9, 0xe2, 0xaf, 1.0), // Yellow
        rgba(0x89, 0xb4, 0xfa, 1.0), // Blue
        rgba(0xf5, 0xc2, 0xe7, 1.0), // Pink
        rgba(0x94, 0xe2, 0xd5, 1.0), // Teal
        rgba(0xba, 0xc2, 0xde, 1.0), // Subtext1 (white)
        // Bright 8-15
        rgba(0x58, 0x5b, 0x70, 1.0), // Surface2 (bright black)
        rgba(0xf3, 0x8b, 0xa8, 1.0), // Red
        rgba(0xa6, 0xe3, 0xa1, 1.0), // Green
        rgba(0xf9, 0xe2, 0xaf, 1.0), // Yellow
        rgba(0x89, 0xb4, 0xfa, 1.0), // Blue
        rgba(0xf5, 0xc2, 0xe7, 1.0), // Pink
        rgba(0x94, 0xe2, 0xd5, 1.0), // Teal
        rgba(0xa6, 0xad, 0xc8, 1.0), // Subtext0 (bright white)
    ];

    let palette_refs: Vec<&RGBA> = palette.iter().collect();
    terminal.set_colors(Some(&fg), Some(&bg), &palette_refs);
    terminal.set_color_cursor(Some(&cursor));
    terminal.set_color_cursor_foreground(Some(&cursor_fg));
    terminal.set_color_highlight(Some(&highlight_bg));

    let font_desc = pango::FontDescription::from_string(DEFAULT_FONT);
    terminal.set_font(Some(&font_desc));
    terminal.set_scrollback_lines(DEFAULT_SCROLLBACK_LINES);
    terminal.set_audible_bell(false);
    terminal.set_bold_is_bright(true);
    terminal.set_scroll_on_output(false);
    terminal.set_scroll_on_keystroke(true);
    terminal.set_allow_hyperlink(true);
    terminal.set_cursor_shape(vte4::CursorShape::Ibeam);
}
