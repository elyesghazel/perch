//! The help overlay: every keybinding of the TUI (#98). The bound ones come
//! from the config, the rest are listed here by the place they work in.

use std::collections::BTreeMap;

use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use unicode_width::UnicodeWidthStr;

use crate::app::{Action, App};
use crate::keys::describe;

type Section = (&'static str, &'static [(&'static str, &'static str)]);

pub(super) const SECTIONS: &[Section] = &[
    (
        "in the sidebar (prefix tab, or the narrow overlay):",
        &[
            ("up / down, j / k", "walk the rows"),
            ("tab / shift+tab", "next / previous row"),
            ("home / end, g / G", "first / last row"),
            ("pgup / pgdn", "ten rows"),
            ("enter, right, l", "open the row"),
            ("esc, q", "back to the pane"),
        ],
    ),
    (
        "watcher or schedule detail:",
        &[
            ("up / down, j / k", "pick an item or run"),
            ("enter", "jump to its pane"),
            ("e", "edit a watcher"),
            ("any other key", "close"),
        ],
    ),
    (
        "command palette:",
        &[
            ("type", "search; > commands only, @ agents only"),
            ("new watcher", "open the watcher form"),
            ("up / down, ^p / ^n", "move"),
            ("tab / shift+tab", "move"),
            ("enter", "run or open"),
            ("esc, ^k, ^c", "close"),
        ],
    ),
    (
        "in an agent pane:",
        &[
            ("enter", "send the message"),
            ("shift+enter, alt+enter", "new line"),
            ("shift+tab", "next safe permission mode"),
            ("up / down", "select a tool row"),
            ("enter (row)", "expand or collapse the tool row"),
            ("pgup / pgdn", "scroll the chat"),
            ("esc", "back to the end of the chat"),
            ("y / a / n", "allow / always allow / deny the request"),
            ("v", "show the request's whole input"),
            ("tab", "switch between the request and writing"),
            ("ctrl+c", "clear the draft, or stop the turn"),
            ("ctrl+r", "resume a session parked at its limit"),
            ("ctrl+o", "continue on the other provider"),
        ],
    ),
    (
        "completing / commands and @ mentions:",
        &[
            ("up / down", "move"),
            ("tab, enter", "take the entry"),
            ("esc", "close the popup"),
            ("@name at a line start", "enter sends to that profile"),
        ],
    ),
    (
        "new agent prompt:",
        &[
            ("tab / shift+tab", "field: task, folder, provider, mode"),
            ("shift+tab (task)", "next safe permission mode"),
            ("shift+enter, alt+enter", "new line in the task"),
            ("left / right, space", "change the provider"),
            ("enter", "start the agent (on mode: open the picker)"),
            ("ctrl+s", "start a continued thread (enter is a new line)"),
            ("esc", "close"),
        ],
    ),
    (
        "scrolling back in a terminal:",
        &[
            ("up / down, j / k", "one line"),
            ("pgup / pgdn, b / f, space", "one page"),
            ("ctrl+u / ctrl+d", "half a page"),
            ("home / end, g / G", "top / bottom"),
            ("esc, q, enter", "leave"),
        ],
    ),
    (
        "notification inbox:",
        &[
            ("up / down, j / k", "move"),
            ("enter", "jump to it"),
            ("x, delete", "dismiss"),
            ("c", "clear all"),
        ],
    ),
    (
        "agent picker:",
        &[
            ("up / down, j / k, tab", "move"),
            ("1-9", "pick by number"),
            ("enter", "start in a new workspace"),
            ("|, v, right", "start as a split right"),
            ("-, s, d", "start as a split down"),
        ],
    ),
    (
        "settings:",
        &[
            ("up / down, j / k, tab", "move"),
            ("left / right, h / l, space", "change"),
            ("enter", "change, or edit a text (esc cancels)"),
            ("s, w", "save to the config file"),
            ("e", "show the config file's path"),
        ],
    ),
    (
        "dialogs:",
        &[
            ("up / down, j / k, enter", "permission mode: pick"),
            ("B", "confirm Bypass"),
            ("y, enter", "confirm closing or detaching"),
            ("enter / esc", "rename: keep / cancel"),
            ("esc", "close any dialog"),
        ],
    ),
    (
        "this help:",
        &[
            ("up / down, j / k, pgup / pgdn", "scroll"),
            ("any other key", "close"),
        ],
    ),
    (
        "mouse:",
        &[
            ("click", "open a sidebar row, focus a pane"),
            ("wheel", "scroll a chat or terminal"),
        ],
    ),
];

/// The key column; longer keys push their description along.
const KEY_W: usize = 30;

pub(super) fn lines(app: &App) -> Vec<Line<'static>> {
    let pal = &app.pal;
    let key = Style::default().fg(pal.text2).add_modifier(Modifier::BOLD);
    let muted = Style::default().fg(pal.muted);
    let row = |k: &str, what: &str| {
        let pad = KEY_W.saturating_sub(k.width()) + 2;
        Line::from(vec![
            Span::styled(format!("  {k}"), key),
            Span::raw(" ".repeat(pad)),
            Span::styled(what.to_string(), Style::default().fg(pal.text)),
        ])
    };
    let head = |t: &str| {
        Line::from(Span::styled(
            t.to_string(),
            muted.add_modifier(Modifier::BOLD),
        ))
    };
    let note = |t: &str| Line::from(Span::styled(t.to_string(), muted));
    let pre = describe(&app.cfg.prefix);
    let mut out = vec![head(&format!(
        "prefix {pre}, then (twice sends it, esc cancels):"
    ))];
    for (table, prefixed) in [(&app.cfg.keys.prefix, true), (&app.cfg.keys.direct, false)] {
        if !prefixed {
            out.push(row("1-9", "switch to workspace"));
            out.push(Line::from(""));
            out.push(head("without prefix:"));
        }
        // Actions that read the same (the four directions) share a line:
        // an action's keys are parted by slashes, the actions by dots.
        let mut order: Vec<&str> = vec![];
        let mut keys = BTreeMap::<&str, Vec<String>>::new();
        for (name, specs) in table {
            if name.starts_with("workspace_") || specs.is_empty() {
                continue;
            }
            let what = Action::describe(name);
            if !keys.contains_key(what) {
                order.push(what);
            }
            keys.entry(what).or_default().push(
                specs
                    .iter()
                    .map(|s| describe(s))
                    .collect::<Vec<_>>()
                    .join(" / "),
            );
        }
        for what in order {
            out.push(row(&keys[what].join(" · "), what));
        }
    }
    out.push(row("M-1..M-9", "switch to workspace"));
    out.push(row("", "(^k goes to the program in a terminal pane)"));
    for (title, keys) in SECTIONS {
        out.push(Line::from(""));
        out.push(head(title));
        out.extend(keys.iter().map(|(k, what)| row(k, what)));
    }
    out.push(Line::from(""));
    out.push(note("rings: amber = needs you, green = finished."));
    out.push(note("agents can ring a pane with `perch notify \"msg\"`."));
    out.push(note(&format!(
        "keys live in {}",
        super::shorten_path(&crate::config::config_path())
    )));
    out
}
