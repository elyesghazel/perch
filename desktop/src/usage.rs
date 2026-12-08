//! Plan usage across the environments (#135): the window on screen hands the
//! shell the accounts its daemon reports, and gets back what the other
//! environments' windows handed in earlier in this run of the app.
//!
//! Only one window is open at a time, so the shell is the one place that has
//! seen more than one daemon. It keeps the last report of each environment in
//! memory only, never on disk, and passes on nothing but what the Usage popup
//! shows: the provider, the daemon's own id of the account, the hash of its
//! sign-in, its preset name, the percentages with their reset times, when
//! they were read and why there are none. No credential, email, path, URL or
//! agent passes through here. Every field is bounded and cleaned, as the
//! tray's are.

use serde::{Deserialize, Serialize};

use crate::tray;

/// Most accounts kept per environment.
const MAX_ROWS: usize = 24;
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

/// Another environment's last report.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Other {
    pub name: String,
    /// As in the list of environments: "online", "offline" or "unknown".
    pub state: &'static str,
    pub rows: Vec<Row>,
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

/// What a page handed in, bounded and cleaned. A row without a provider or
/// an account it can be told apart by is left out; at most `MAX_ROWS` remain,
/// one per account.
pub fn checked(rows: Vec<Row>) -> Vec<Row> {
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
                resets_at: time(w.resets_at),
            });
        }
        kept.push(Row {
            provider: row.provider,
            account: row.account,
            label: tray::clean(&row.label, MAX_LABEL),
            windows,
            updated_at: time(Some(row.updated_at)).unwrap_or(0),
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
        let kept = checked(vec![
            odd,
            row("claude", "00000000000000aa"),
            row("", "00000000000000bb"),
            row("codex", ""),
            row("codex", "../../etc"),
            row("codex", "00000000000000bb"),
        ]);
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
        assert_eq!(checked(rows).len(), MAX_ROWS);
    }
}
