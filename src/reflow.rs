//! Resize a vt100 screen the way terminals do (#130): vt100 cuts every row at
//! the new width, so a width change rebuilds the normal grid from its logical
//! lines instead, letting them wrap again at the new width.

use std::num::NonZeroU16;

use unicode_width::UnicodeWidthChar;
use vt100::capture::{BasicFormattedCaptureRange, BasicFormattedCaptureState, RowContents};

/// Counts rows that scroll out of the rebuilt screen's history.
#[derive(Default)]
struct Dropped(usize);

impl vt100::Callbacks for Dropped {
    fn on_scroll(&mut self, _: RowContents<'_>, _: bool) {
        self.0 += 1;
    }
}

/// Resize `screen` to `rows` x `cols`, re-wrapping the normal grid and its
/// history when the width changes. The alternate grid is cut as before: the
/// program drawing it repaints on SIGWINCH.
pub fn resize(screen: &mut vt100::Screen, rows: u16, cols: u16) {
    let (rows, cols) = (nonzero(rows), nonzero(cols));
    let (old_rows, old_cols) = screen.size();
    if (rows, cols) == (old_rows, old_cols) {
        return;
    }
    if cols == old_cols {
        screen.set_size(rows, cols);
        return;
    }
    let mut parser = if screen.alternate_screen() {
        // Read the normal grid from a copy, as Session::format_screen does.
        let mut normal = vt100::Parser::new(old_rows, old_cols, 0);
        *normal.screen_mut() = screen.clone();
        normal.process(b"\x1b[?47l");
        let mut parser = rewrap(normal.screen_mut(), rows, cols);
        let mut alternate = screen.clone();
        alternate.set_size(rows, cols);
        parser.process(b"\x1b[?1049h");
        parser.process(alternate.contents_formatted().as_bytes());
        parser
    } else {
        let mut parser = rewrap(screen, rows, cols);
        if screen.hide_cursor() {
            parser.process(b"\x1b[?25l");
        }
        parser
    };
    parser.process(screen.input_mode_formatted().as_bytes());
    parser.process(screen.attributes_formatted().as_bytes());
    *screen = parser.screen().clone();
}

/// A screen of `rows` x `cols` holding the normal grid of `old` (history
/// included), one logical line at a time, with the cursor on its character.
fn rewrap(old: &mut vt100::Screen, rows: NonZeroU16, cols: NonZeroU16) -> vt100::Parser<Dropped> {
    // The capacity of the active grid, so `old` must show its normal one.
    let mut new =
        vt100::Parser::new_with_callbacks(rows, cols, old.scrollback_capacity(), Dropped(0));
    old.set_scrollback(0);
    let (old_rows, old_cols) = old.size();
    let mut text = String::new();
    let mut state = BasicFormattedCaptureState::new();
    // Writing to a String cannot fail.
    let _ =
        old.write_contents_formatted_basic(&mut text, BasicFormattedCaptureRange::Full(&mut state));
    let mut lines: Vec<&str> = text.split('\n').collect();

    // The capture ends a line after each row that did not wrap: count those
    // below the cursor to find its line, and the wrapped rows above it.
    let (row, col) = old.cursor_position();
    let below = (row..old_rows.get() - 1)
        .filter(|&r| !old.row_wrapped(r))
        .count();
    let line = lines.len() - 1 - below;
    let above = (0..row).rev().take_while(|&r| old.row_wrapped(r)).count();
    let cells = above * usize::from(old_cols.get()) + usize::from(col);
    // Blank rows under the cursor are not content: drop them, as terminals do.
    while lines.len() > line + 1 && lines.last() == Some(&"") {
        lines.pop();
    }

    for l in &lines[..line] {
        new.process(l.as_bytes());
        new.process(b"\r\n");
    }
    let (before, after, width) = split_at_cells(lines[line], cells);
    new.process(before.as_bytes());
    let (rows, cols) = new.screen().size();
    let (r, c) = new.screen().cursor_position();
    // The cursor may sit past the line's last character.
    let at = usize::from(c) + cells.saturating_sub(width);
    let r = (usize::from(r) + at / usize::from(cols.get())).min(usize::from(rows.get() - 1));
    let c = at % usize::from(cols.get());
    let scrolled = |p: &vt100::Parser<Dropped>| p.screen().scrollback_len() + p.callbacks().0;
    let start = scrolled(&new);
    new.process(after.as_bytes());
    for l in &lines[line + 1..] {
        new.process(b"\r\n");
        new.process(l.as_bytes());
    }
    let r = r.saturating_sub(scrolled(&new) - start);
    new.process(format!("\x1b[m\x1b[{};{}H", r + 1, c + 1).as_bytes());
    new
}

/// Split a captured line (text and SGR codes) after `cells` columns of text.
/// Also returns the columns the first part covers.
fn split_at_cells(line: &str, cells: usize) -> (&str, &str, usize) {
    let mut width = 0;
    let mut chars = line.char_indices();
    while let Some((i, c)) = chars.next() {
        if c == '\x1b' {
            // SGR: ESC [ ... m
            for (_, c) in chars.by_ref() {
                if c == 'm' {
                    break;
                }
            }
            continue;
        }
        if width >= cells {
            return (&line[..i], &line[i..], width);
        }
        width += c.width().unwrap_or(0);
    }
    (line, "", width)
}

fn nonzero(n: u16) -> NonZeroU16 {
    NonZeroU16::new(n).unwrap_or(NonZeroU16::MIN)
}

#[cfg(test)]
mod tests {
    use super::resize;

    fn rows(screen: &vt100::Screen) -> Vec<String> {
        let (_, cols) = screen.size();
        screen
            .rows(0, cols.get())
            .map(|r| r.trim_end().to_string())
            .collect()
    }

    /// #130: narrowing and widening again keeps every character and the
    /// cursor on the same character.
    #[test]
    fn narrow_then_wide_keeps_text_and_cursor() {
        let mut parser = vt100::Parser::new(6.try_into().unwrap(), 30.try_into().unwrap(), 100);
        let long = "0123456789abcdefghijklmnopqrstuvwxyz";
        parser.process(format!("{long}\r\n\x1b[31mred line\x1b[m\r\n$ cmd").as_bytes());
        parser.process(b"\x1b[3D");
        let before = rows(parser.screen());
        assert_eq!(parser.screen().cursor_position(), (3, 2));

        resize(parser.screen_mut(), 6, 12);
        assert_eq!(
            rows(parser.screen()),
            [
                "0123456789ab",
                "cdefghijklmn",
                "opqrstuvwxyz",
                "red line",
                "$ cmd",
                ""
            ]
        );
        assert_eq!(parser.screen().cursor_position(), (4, 2));
        assert_eq!(
            parser.screen().cell(3, 0).unwrap().fgcolor(),
            vt100::Color::Idx(1)
        );

        resize(parser.screen_mut(), 6, 30);
        assert_eq!(rows(parser.screen()), before);
        assert_eq!(parser.screen().cursor_position(), (3, 2));
        // Output after the resize lands where the cursor is.
        parser.process(b"X");
        assert_eq!(rows(parser.screen())[3], "$ Xmd");
    }

    /// Lines that no longer fit go to the scrollback, and come back.
    #[test]
    fn rewrapped_lines_scroll_into_history_and_back() {
        let mut parser = vt100::Parser::new(3.try_into().unwrap(), 20.try_into().unwrap(), 100);
        parser.process(b"first line of text\r\nsecond line of text\r\n$ ");
        resize(parser.screen_mut(), 3, 10);
        assert_eq!(parser.screen().scrollback_len(), 2);
        assert_eq!(rows(parser.screen()), ["second lin", "e of text", "$"]);
        assert_eq!(parser.screen().cursor_position(), (2, 2));

        resize(parser.screen_mut(), 3, 20);
        assert_eq!(parser.screen().scrollback_len(), 0);
        assert_eq!(
            rows(parser.screen()),
            ["first line of text", "second line of text", "$"]
        );
        assert_eq!(parser.screen().cursor_position(), (2, 2));
    }

    /// In a full-screen program the normal grid is re-wrapped underneath and
    /// comes back when the program exits.
    #[test]
    fn normal_grid_rewraps_under_the_alternate_screen() {
        let mut parser = vt100::Parser::new(4.try_into().unwrap(), 20.try_into().unwrap(), 100);
        parser.process(b"a long line of output\r\n$ vim\r\n\x1b[?1049h\x1b[?2004h\x1b[HEDITOR");
        resize(parser.screen_mut(), 4, 10);
        assert!(parser.screen().alternate_screen());
        assert!(parser.screen().bracketed_paste());
        assert_eq!(rows(parser.screen())[0], "EDITOR");
        resize(parser.screen_mut(), 4, 20);
        parser.process(b"\x1b[?1049l");
        assert_eq!(rows(parser.screen())[..2], ["a long line of outpu", "t"]);
        assert_eq!(rows(parser.screen())[2], "$ vim");
    }
}
