//! Plan usage across the environments (#135): the window on screen hands the
//! shell the accounts its daemon reports, and gets back what the other
//! environments' windows handed in earlier in this run of the app.
//!
//! Only one window is open at a time, so the shell is the one place that has
//! seen more than one daemon. It keeps the last report of each environment in
//! memory only, never on disk. A page hands in its accounts with the daemon's
//! id of each and the hash of its sign-in; the shell matches them and hands
//! back only what the Usage popup shows of the others: the provider, the
//! preset name, the percentages with their reset times, when they were read
//! and why there are none, with an opaque group per login and, for a login
//! the asking page has too, its own account id. Another environment's
//! account ids and sign-in hashes never reach a page, so a page can't pose as
//! another's account. No credential, email, path, URL or agent passes
//! through here. Every field is bounded and cleaned, as the tray's are.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::tray;

/// Most accounts kept per environment.
const MAX_ROWS: usize = 24;
/// Most accounts a page may hand in at all.
pub const MAX_INPUT: usize = 4 * MAX_ROWS;
/// The furthest a reset may be ahead: a weekly window and a day of slack.
const HORIZON: u64 = 8 * 86_400;
/// Groups remembered before they are started afresh.
const MAX_GROUPS: usize = 4096;
/// Most windows per account: the 5-hour one, the weekly one and one other.
const MAX_WINDOWS: usize = 3;
const MAX_NAME: usize = 32;
const MAX_LABEL: usize = 64;
const MAX_NOTE: usize = 200;
/// Times past this are not times.
const MAX_TIME: u64 = 1 << 40;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Window {
    kind: String,
    used: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    resets_at: Option<u64>,
}

/// One account as its daemon reported it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Row {
    provider: String,
    /// The daemon's random id of the account: the same in two environments
    /// only when both names lead to the same daemon.
    account: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    windows: Vec<Window>,
    /// Unix seconds of the daemon's read; 0 when never.
    #[serde(default)]
    updated_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    /// The daemon's hash of the sign-in: the same login on two machines has
    /// the same one. Only a hash is let through.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    identity: Option<String>,
}

/// One of another environment's accounts, as a page gets it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Seen {
    /// The same for one login in every environment, and nothing else: a
    /// number given out in this run of the app.
    group: String,
    /// The asking page's own account id for this login, when it has one.
    #[serde(skip_serializing_if = "Option::is_none")]
    mine: Option<String>,
    /// Whether the daemon could tell which login it is.
    known: bool,
    provider: String,
    label: String,
    windows: Vec<Window>,
    updated_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

/// Another environment's last report.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Other {
    pub name: String,
    /// As in the list of environments: "online", "offline" or "unknown".
    pub state: &'static str,
    pub rows: Vec<Seen>,
}

/// The opaque group numbers of this run, per login.
#[derive(Debug, Default)]
pub struct Groups {
    ids: HashMap<String, u64>,
    next: u64,
}

impl Groups {
    pub fn of(&mut self, key: String) -> String {
        if self.ids.len() >= MAX_GROUPS && !self.ids.contains_key(&key) {
            self.ids.clear();
        }
        let next = &mut self.next;
        let id = *self.ids.entry(key).or_insert_with(|| {
            *next += 1;
            *next
        });
        format!("g{id}")
    }
}

/// What the page with accounts `mine` gets of another environment's `rows`.
/// A row is the page's own login when the provider matches and so does the
/// sign-in hash, or the account id (two names for one daemon). Rows of one
/// login in several other environments share a group.
pub fn seen(mine: &[Row], rows: &[Row], groups: &mut Groups) -> Vec<Seen> {
    rows.iter()
        .map(|row| {
            let key = match &row.identity {
                Some(identity) => format!("i\0{}\0{identity}", row.provider),
                None => format!("a\0{}\0{}", row.provider, row.account),
            };
            let own = mine.iter().find(|m| {
                m.provider == row.provider
                    && (m.account == row.account
                        || (m.identity.is_some() && m.identity == row.identity))
            });
            Seen {
                group: groups.of(key),
                mine: own.map(|m| m.account.clone()),
                known: row.identity.is_some(),
                provider: row.provider.clone(),
                label: row.label.clone(),
                windows: row.windows.clone(),
                updated_at: row.updated_at,
                note: row.note.clone(),
            }
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shared {
    /// The environment the asking window shows.
    pub here: String,
    pub others: Vec<Other>,
}

fn is_word(text: &str, max: usize) -> bool {
    !text.is_empty()
        && text.len() <= max
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_hash(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn time(at: Option<u64>) -> Option<u64> {
    at.filter(|&t| t > 0 && t < MAX_TIME)
}

/// What a page handed in at `now` (Unix seconds), bounded and cleaned. A row
/// without a provider or an account it can be told apart by is left out; at
/// most `MAX_ROWS` remain, one per account. No read is newer than now, and no
/// reset further ahead than `HORIZON`.
pub fn checked(rows: Vec<Row>, now: u64) -> Vec<Row> {
    let mut kept: Vec<Row> = Vec::new();
    for row in rows {
        if kept.len() == MAX_ROWS {
            break;
        }
        if !is_word(&row.provider, MAX_NAME)
            || !is_word(&row.account, MAX_NAME)
            || kept
                .iter()
                .any(|k| k.provider == row.provider && k.account == row.account)
        {
            continue;
        }
        let mut windows: Vec<Window> = Vec::new();
        for w in row.windows {
            let kind = match w.kind.as_str() {
                k @ ("five_hour" | "weekly" | "other") => k,
                _ => continue,
            };
            if windows.len() == MAX_WINDOWS
                || !w.used.is_finite()
                || windows.iter().any(|k| k.kind == kind)
            {
                continue;
            }
            windows.push(Window {
                kind: kind.to_string(),
                used: w.used.clamp(0.0, 100.0).round(),
                resets_at: time(w.resets_at).map(|t| t.min(now + HORIZON)),
            });
        }
        kept.push(Row {
            provider: row.provider,
            account: row.account,
            label: tray::clean(&row.label, MAX_LABEL),
            windows,
            updated_at: time(Some(row.updated_at)).map_or(0, |t| t.min(now)),
            note: row
                .note
                .map(|n| tray::clean(&n, MAX_NOTE))
                .filter(|n| !n.is_empty()),
            identity: row.identity.filter(|i| is_hash(i)),
        });
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(provider: &str, account: &str) -> Row {
        Row {
            provider: provider.into(),
            account: account.into(),
            label: provider.into(),
            windows: vec![Window {
                kind: "five_hour".into(),
                used: 42.0,
                resets_at: Some(2_000_000_000),
            }],
            updated_at: 1_900_000_000,
            note: None,
            identity: Some("ab".repeat(32)),
        }
    }

    const NOW: u64 = 1_950_000_000;

    #[test]
    fn a_report_is_bounded_and_cleaned() {
        let mut odd = row("claude", "00000000000000aa");
        odd.label = "work\u{202e}\nplan".into();
        odd.note = Some("  ".into());
        odd.updated_at = u64::MAX;
        odd.identity = Some("someone@example.com".into());
        odd.windows = vec![
            Window {
                kind: "five_hour".into(),
                used: 140.4,
                resets_at: Some(u64::MAX),
            },
            Window {
                kind: "five_hour".into(),
                used: 1.0,
                resets_at: None,
            },
            Window {
                kind: "monthly".into(),
                used: 1.0,
                resets_at: None,
            },
            Window {
                kind: "weekly".into(),
                used: f64::NAN,
                resets_at: None,
            },
        ];
        let kept = checked(
            vec![
                odd,
                row("claude", "00000000000000aa"),
                row("", "00000000000000bb"),
                row("codex", ""),
                row("codex", "../../etc"),
                row("codex", "00000000000000bb"),
            ],
            NOW,
        );
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].label, "work  plan");
        assert_eq!(kept[0].note, None);
        assert_eq!(kept[0].updated_at, 0);
        assert_eq!(kept[0].identity, None);
        assert_eq!(kept[1].identity, Some("ab".repeat(32)));
        assert_eq!(
            kept[0].windows,
            vec![Window {
                kind: "five_hour".into(),
                used: 100.0,
                resets_at: None
            }]
        );
        assert_eq!(kept[1].provider, "codex");
    }

    #[test]
    fn a_long_report_is_cut() {
        let rows = (0..100)
            .map(|i| row("claude", &format!("{i:016x}")))
            .collect();
        assert_eq!(checked(rows, NOW).len(), MAX_ROWS);
    }

    #[test]
    fn no_read_is_newer_than_now_and_no_reset_further_than_eight_days() {
        let mut far = row("claude", "00000000000000aa");
        far.updated_at = (1 << 40) - 1;
        far.windows[0].resets_at = Some((1 << 40) - 1);
        let kept = checked(vec![far], NOW);
        assert_eq!(kept[0].updated_at, NOW);
        assert_eq!(kept[0].windows[0].resets_at, Some(NOW + HORIZON));
    }

    #[test]
    fn a_page_learns_no_other_account_id_or_sign_in() {
        let mut groups = Groups::default();
        let mine = checked(vec![row("claude", "00000000000000aa")], NOW);
        let mut work = row("claude", "00000000000000cc");
        work.identity = Some("cd".repeat(32));
        let mut key = row("codex", "00000000000000dd");
        key.identity = None;
        let theirs = checked(vec![row("claude", "00000000000000bb"), work, key], NOW);
        let seen = seen(&mine, &theirs, &mut groups);
        let text = serde_json::to_string(&seen).unwrap();
        for id in [
            "00000000000000bb",
            "00000000000000cc",
            "00000000000000dd",
            "ab",
            "cd",
        ] {
            assert!(
                !text.contains(&id.repeat(if id.len() == 2 { 32 } else { 1 })),
                "{text}"
            );
        }
        assert!(
            !text.contains("account") && !text.contains("identity"),
            "{text}"
        );
        // The same login points at the page's own account; others don't.
        assert_eq!(seen[0].mine.as_deref(), Some("00000000000000aa"));
        assert_eq!((seen[1].mine.as_deref(), seen[1].known), (None, true));
        assert_eq!((seen[2].mine.as_deref(), seen[2].known), (None, false));
        // One login in two environments is one group, every run of `seen`.
        let again = super::seen(&[], &theirs[..1], &mut groups);
        assert_eq!(again[0].group, seen[0].group);
        assert_ne!(seen[1].group, seen[0].group);
        assert_ne!(seen[2].group, seen[1].group);
    }
}
