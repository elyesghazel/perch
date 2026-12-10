//! Token history across the environments (#226): the window on screen hands
//! the shell the history its daemon reports, and gets back every environment's
//! history that was handed in during this run of the app, plus all of them
//! added up.
//!
//! As with the plan limits (see `usage`), only one window is open at a time, so
//! the shell is the one place that has seen more than one daemon. It keeps each
//! environment's last report in memory only.
//!
//! **Counted once.** A session's log can exist in two environments (a synced
//! folder, a copied project). Its key is the hash the daemon puts on every
//! session row: sha256 over the provider and the session id taken from the
//! log's file name, cut to 8 bytes, so the same in every environment (see the
//! daemon's `session_of`). A session found in several environments is counted
//! in the one that holds the most tokens of it (the first listed on a tie), and
//! left out of the others. Tokens whose logs have no session id, or that came
//! from an environment whose daemon sends no session rows (`checked: false`),
//! are counted in their own environment as they are; the page says so.
//!
//! **Separation.** The page never learns another environment's account ids:
//! every account it gets, its own environment's too, has an opaque id given
//! out in this run, one per (environment, account). Session hashes are used
//! here and never sent back. A report is bounded and cleaned like the tray's.
//!
//! **Offline.** An environment is never dropped silently: every environment
//! that can be opened is named in the answer, with whether its window was
//! open in this run, whether it answers now, and when its numbers are from. An
//! offline environment keeps its last report in the sums.

use std::collections::{BTreeMap, HashMap};

use serde::{Deserialize, Serialize};

use crate::{tray, usage::Groups};

/// Most rows a report may hold, and sessions rows (the daemon's own cap).
pub const MAX_ROWS: usize = 40_000;
pub const MAX_SESSION_ROWS: usize = 60_000;
const MAX_ACCOUNTS: usize = 48;
const MAX_WORD: usize = 64;
const MAX_LABEL: usize = 96;
/// Counts past this are not counts (a petatoken).
const MAX_COUNT: u64 = 1 << 50;
const MAX_COST: f64 = 1e12;

/// One day, account, model and tier, as the daemon's `usage_history` gives it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Row {
    day: String,
    account: String,
    model: String,
    tier: String,
    #[serde(default)]
    input: u64,
    #[serde(default)]
    output: u64,
    #[serde(default)]
    cache_write_5m: u64,
    #[serde(default)]
    cache_write_1h: u64,
    #[serde(default)]
    cache_write_other: u64,
    #[serde(default)]
    cache_read: u64,
    #[serde(default)]
    web_searches: u64,
    #[serde(default)]
    cost_usd: Option<f64>,
}

impl Row {
    fn tokens(&self) -> u64 {
        self.input
            + self.output
            + self.cache_write_5m
            + self.cache_write_1h
            + self.cache_write_other
            + self.cache_read
    }

    fn cell(&self) -> (String, String, String, String) {
        (
            self.day.clone(),
            self.account.clone(),
            self.model.clone(),
            self.tier.clone(),
        )
    }

    fn take(&mut self, other: &Row) {
        let sub = |a: &mut u64, b: u64| *a = a.saturating_sub(b);
        sub(&mut self.input, other.input);
        sub(&mut self.output, other.output);
        sub(&mut self.cache_write_5m, other.cache_write_5m);
        sub(&mut self.cache_write_1h, other.cache_write_1h);
        sub(&mut self.cache_write_other, other.cache_write_other);
        sub(&mut self.cache_read, other.cache_read);
        sub(&mut self.web_searches, other.web_searches);
        // A cell with an unpriced part stays as it is.
        if let (Some(a), Some(b)) = (self.cost_usd, other.cost_usd) {
            self.cost_usd = Some((a - b).max(0.0));
        }
    }
}

/// A row of the ledger split by session.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct SessionRow {
    session: String,
    #[serde(flatten)]
    row: Row,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Account {
    id: String,
    provider: String,
    #[serde(default)]
    label: String,
}

/// What a page hands in: its daemon's reply to `usage_history`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Report {
    rows: Vec<Row>,
    accounts: Vec<Account>,
    #[serde(default)]
    sessions: Vec<SessionRow>,
    /// The daemon sent its session rows; without them nothing of it is
    /// matched with another environment.
    #[serde(default)]
    sessions_known: bool,
    #[serde(default)]
    since: Option<String>,
}

fn is_word(text: &str, max: usize) -> bool {
    !text.is_empty()
        && text.len() <= max
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+'))
}

fn is_day(text: &str) -> bool {
    let b = text.as_bytes();
    b.len() == 10
        && b.iter().enumerate().all(|(i, c)| {
            if i == 4 || i == 7 {
                *c == b'-'
            } else {
                c.is_ascii_digit()
            }
        })
}

fn is_session(text: &str) -> bool {
    text.len() == 16 && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn clean_row(mut r: Row) -> Option<Row> {
    if !is_day(&r.day) || !is_word(&r.account, MAX_WORD) || !is_word(&r.tier, MAX_WORD) {
        return None;
    }
    r.model = tray::clean(&r.model, MAX_WORD);
    if r.model.is_empty() {
        return None;
    }
    for n in [
        &mut r.input,
        &mut r.output,
        &mut r.cache_write_5m,
        &mut r.cache_write_1h,
        &mut r.cache_write_other,
        &mut r.cache_read,
        &mut r.web_searches,
    ] {
        *n = (*n).min(MAX_COUNT);
    }
    r.cost_usd = r
        .cost_usd
        .filter(|c| c.is_finite())
        .map(|c| c.clamp(0.0, MAX_COST));
    Some(r)
}

/// A report bounded and cleaned. Too many rows is a refusal, not a cut: half
/// a history would add up to wrong numbers.
pub fn checked(report: Report) -> Result<Report, String> {
    if report.rows.len() > MAX_ROWS || report.sessions.len() > MAX_SESSION_ROWS {
        return Err("too many rows".into());
    }
    let mut accounts: Vec<Account> = Vec::new();
    for a in report.accounts {
        if accounts.len() == MAX_ACCOUNTS {
            break;
        }
        if !is_word(&a.id, MAX_WORD)
            || !matches!(a.provider.as_str(), "claude" | "codex")
            || accounts.iter().any(|k| k.id == a.id)
        {
            continue;
        }
        accounts.push(Account {
            label: tray::clean(&a.label, MAX_LABEL),
            ..a
        });
    }
    let known = |id: &str| accounts.iter().any(|a| a.id == id);
    let rows = report
        .rows
        .into_iter()
        .filter_map(clean_row)
        .filter(|r| known(&r.account))
        .collect();
    let sessions = report
        .sessions
        .into_iter()
        .filter(|s| is_session(&s.session))
        .filter_map(|s| {
            Some(SessionRow {
                session: s.session,
                row: clean_row(s.row)?,
            })
        })
        .filter(|s| known(&s.row.account))
        .collect();
    Ok(Report {
        rows,
        accounts,
        sessions,
        sessions_known: report.sessions_known,
        since: report.since.filter(|d| is_day(d)),
    })
}

/// Each report's rows with the sessions counted in another environment taken
/// out. `reports` is in the order of the environments: on a tie the earlier
/// one keeps the session.
pub fn deduped(reports: &[(usize, &Report)]) -> Vec<Vec<Row>> {
    // Tokens of each session per environment (by position in `reports`).
    let mut held: HashMap<&str, Vec<(usize, u64)>> = HashMap::new();
    for (pos, (_, report)) in reports.iter().enumerate() {
        if !report.sessions_known {
            continue;
        }
        let mut mine: HashMap<&str, u64> = HashMap::new();
        for s in &report.sessions {
            *mine.entry(&s.session).or_default() += s.row.tokens();
        }
        for (session, tokens) in mine {
            held.entry(session).or_default().push((pos, tokens));
        }
    }
    // The owner: most tokens, the earlier environment on a tie.
    let owner = |session: &str| -> Option<usize> {
        held.get(session)?
            .iter()
            .max_by_key(|(pos, tokens)| (*tokens, std::cmp::Reverse(*pos)))
            .map(|(pos, _)| *pos)
    };
    reports
        .iter()
        .enumerate()
        .map(|(pos, (_, report))| {
            let mut cells: BTreeMap<_, Row> = BTreeMap::new();
            for r in &report.rows {
                match cells.get_mut(&r.cell()) {
                    Some(c) => add(c, r),
                    None => {
                        cells.insert(r.cell(), r.clone());
                    }
                }
            }
            if report.sessions_known {
                for s in &report.sessions {
                    if owner(&s.session).is_some_and(|o| o != pos)
                        && let Some(cell) = cells.get_mut(&s.row.cell())
                    {
                        cell.take(&s.row);
                    }
                }
            }
            cells.into_values().filter(|r| r.tokens() > 0).collect()
        })
        .collect()
}

fn add(c: &mut Row, r: &Row) {
    c.input += r.input;
    c.output += r.output;
    c.cache_write_5m += r.cache_write_5m;
    c.cache_write_1h += r.cache_write_1h;
    c.cache_write_other += r.cache_write_other;
    c.cache_read += r.cache_read;
    c.web_searches += r.web_searches;
    c.cost_usd = match (c.cost_usd, r.cost_usd) {
        (Some(a), Some(b)) => Some(a + b),
        _ => None,
    };
}

// ---- What a page gets ----------------------------------------------------------

/// One account, with an id that means nothing outside this run of the app.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Named {
    id: String,
    provider: String,
    label: String,
    /// The environment it belongs to, by name.
    env: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Slice {
    rows: Vec<Row>,
    accounts: Vec<Named>,
    since: Option<String>,
}

/// Every environment that can be opened, named with how far its numbers go.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Note {
    pub name: String,
    /// The window on screen, the environment the numbers come from first.
    pub here: bool,
    /// Its window was open in this run, so there are numbers of it.
    pub loaded: bool,
    /// As in the list of environments: "online", "offline" or "unknown".
    pub state: &'static str,
    /// Unix seconds of its report; 0 when it has none.
    pub reported_at: u64,
    /// Its daemon sent session rows, so its sessions are counted once.
    pub checked: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Each {
    pub name: String,
    #[serde(flatten)]
    slice: Slice,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shared {
    pub envs: Vec<Note>,
    /// Every loaded environment added up, a session in several counted once.
    pub all: Slice,
    /// Each loaded environment alone, as its daemon reported it.
    pub each: Vec<Each>,
}

/// What the shell knows of one environment that can be opened.
pub struct Env<'a> {
    pub at: usize,
    pub name: &'a str,
    pub state: &'static str,
    pub here: bool,
    pub report: Option<&'a (Report, u64)>,
}

fn slice(env: &str, at: usize, report: &Report, rows: Vec<Row>, groups: &mut Groups) -> Slice {
    let mut id = |account: &str| groups.of(format!("h\0{at}\0{account}"));
    Slice {
        accounts: report
            .accounts
            .iter()
            .map(|a| Named {
                id: id(&a.id),
                provider: a.provider.clone(),
                label: a.label.clone(),
                env: env.to_string(),
            })
            .collect(),
        rows: rows
            .into_iter()
            .map(|r| Row {
                account: id(&r.account),
                ..r
            })
            .collect(),
        since: report.since.clone(),
    }
}

/// The answer for a page: `envs` in the order of the app's list.
pub fn share(envs: &[Env], groups: &mut Groups) -> Shared {
    let loaded: Vec<(usize, &Env, &Report)> = envs
        .iter()
        .filter_map(|e| Some((e.at, e, &e.report?.0)))
        .collect();
    let rows = deduped(
        &loaded
            .iter()
            .map(|(at, _, r)| (*at, *r))
            .collect::<Vec<_>>(),
    );
    let mut all = Slice {
        rows: Vec::new(),
        accounts: Vec::new(),
        since: None,
    };
    let mut each = Vec::new();
    for ((at, env, report), deduped) in loaded.iter().zip(rows) {
        let mine = slice(env.name, *at, report, deduped, groups);
        all.rows.extend(mine.rows);
        all.accounts.extend(mine.accounts);
        all.since = match (all.since.take(), &report.since) {
            (Some(a), Some(b)) => Some(a.min(b.clone())),
            (a, b) => a.or_else(|| b.clone()),
        };
        // Alone, an environment is shown whole: nothing is taken out of it.
        let whole = report.rows.clone();
        each.push(Each {
            name: env.name.to_string(),
            slice: slice(env.name, *at, report, whole, groups),
        });
    }
    Shared {
        envs: envs
            .iter()
            .map(|e| Note {
                name: e.name.to_string(),
                here: e.here,
                loaded: e.report.is_some(),
                state: e.state,
                reported_at: e.report.map_or(0, |r| r.1),
                checked: e.report.is_some_and(|r| r.0.sessions_known),
            })
            .collect(),
        all,
        each,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn report(account: &str, rows: &[(&str, u64)], sessions: &[(&str, &str, u64)]) -> Report {
        let row = |day: &str, input: u64| {
            json!({"day": day, "account": account, "model": "claude-opus-5-5",
                   "tier": "standard", "input": input, "cost_usd": input as f64 / 100.0})
        };
        serde_json::from_value(json!({
            "rows": rows.iter().map(|(d, n)| row(d, *n)).collect::<Vec<_>>(),
            "accounts": [{"id": account, "provider": "claude", "label": "claude"}],
            "sessions": sessions.iter().map(|(s, d, n)| {
                let mut r = row(d, *n);
                r["session"] = json!(s);
                r
            }).collect::<Vec<_>>(),
            "sessions_known": true,
            "since": rows.first().map(|r| r.0),
        }))
        .unwrap()
    }

    const S1: &str = "aaaaaaaaaaaaaaaa";
    const S2: &str = "bbbbbbbbbbbbbbbb";

    fn total(rows: &[Row]) -> u64 {
        rows.iter().map(Row::tokens).sum()
    }

    #[test]
    fn a_session_in_two_environments_is_counted_once() {
        // pc: S1 (100 of 130) and 30 of its own; vps: S1 (100) and S2 (50).
        let pc = report("a1", &[("2026-12-01", 130)], &[(S1, "2026-12-01", 100)]);
        let vps = report(
            "a2",
            &[("2026-12-01", 150)],
            &[(S1, "2026-12-01", 100), (S2, "2026-12-01", 50)],
        );
        let rows = deduped(&[(0, &pc), (1, &vps)]);
        // A tie goes to the first environment: S1 stays in pc only.
        assert_eq!(total(&rows[0]), 130);
        assert_eq!(total(&rows[1]), 50);
        assert_eq!(rows[1][0].cost_usd, Some(0.5));
        // Counted once, the sum is what the two hold without the copy.
        assert_eq!(total(&rows[0]) + total(&rows[1]), 130 + 150 - 100);
    }

    #[test]
    fn the_environment_with_most_of_a_session_keeps_it() {
        let pc = report("a1", &[("2026-12-01", 40)], &[(S1, "2026-12-01", 40)]);
        let vps = report("a2", &[("2026-12-01", 100)], &[(S1, "2026-12-01", 100)]);
        let rows = deduped(&[(0, &pc), (1, &vps)]);
        assert_eq!((total(&rows[0]), total(&rows[1])), (0, 100));
        // The same answer in either order.
        let rows = deduped(&[(1, &vps), (0, &pc)]);
        assert_eq!((total(&rows[0]), total(&rows[1])), (100, 0));
    }

    #[test]
    fn what_has_no_session_or_no_session_rows_counts_where_it_is() {
        let pc = report("a1", &[("2026-12-01", 70)], &[]);
        let mut old = report("a2", &[("2026-12-01", 30)], &[(S1, "2026-12-01", 30)]);
        old.sessions_known = false;
        let vps = report("a3", &[("2026-12-01", 30)], &[(S1, "2026-12-01", 30)]);
        let rows = deduped(&[(0, &pc), (1, &old), (2, &vps)]);
        assert_eq!(
            rows.iter().map(|r| total(r)).collect::<Vec<_>>(),
            [70, 30, 30]
        );
    }

    #[test]
    fn a_split_over_days_and_models_is_taken_out_cell_by_cell() {
        let pc = report(
            "a1",
            &[("2026-12-01", 10), ("2026-12-02", 10)],
            &[(S1, "2026-12-01", 10), (S1, "2026-12-02", 10)],
        );
        let vps = report(
            "a2",
            &[("2026-12-01", 25), ("2026-12-02", 10)],
            &[(S1, "2026-12-01", 10), (S1, "2026-12-02", 10)],
        );
        let rows = deduped(&[(0, &pc), (1, &vps)]);
        // vps keeps the 15 of day one that is not S1, and nothing of day two.
        assert_eq!(rows[1].len(), 1);
        assert_eq!(rows[1][0].day, "2026-12-01");
        assert_eq!(rows[1][0].input, 15);
    }

    fn at<'a>(
        i: usize,
        name: &'a str,
        state: &'static str,
        r: Option<&'a (Report, u64)>,
    ) -> Env<'a> {
        Env {
            at: i,
            name,
            state,
            here: i == 0,
            report: r,
        }
    }

    #[test]
    fn an_environment_that_is_offline_is_named_and_still_counted() {
        let pc = (report("a1", &[("2026-12-01", 100)], &[]), 1_900_000_100);
        let vps = (report("a2", &[("2026-12-01", 50)], &[]), 1_900_000_000);
        let mut groups = Groups::default();
        let shared = share(
            &[
                at(0, "pc", "online", Some(&pc)),
                at(1, "vps", "offline", Some(&vps)),
                at(2, "spare", "unknown", None),
            ],
            &mut groups,
        );
        let notes: Vec<_> = shared
            .envs
            .iter()
            .map(|n| (n.name.as_str(), n.state, n.loaded, n.reported_at))
            .collect();
        assert_eq!(
            notes,
            [
                ("pc", "online", true, 1_900_000_100),
                ("vps", "offline", true, 1_900_000_000),
                ("spare", "unknown", false, 0)
            ]
        );
        assert_eq!(total(&shared.all.rows), 150);
        assert_eq!(shared.each.len(), 2);
        assert!(shared.each.iter().all(|e| e.name != "spare"));
        assert_eq!(shared.all.since.as_deref(), Some("2026-12-01"));
    }

    #[test]
    fn a_page_gets_opaque_account_ids_and_no_session() {
        let pc = (
            report(
                "0011223344556677",
                &[("2026-12-01", 100)],
                &[(S1, "2026-12-01", 100)],
            ),
            1,
        );
        // The same folder on another machine has the same account id.
        let vps = (
            report(
                "0011223344556677",
                &[("2026-12-01", 50)],
                &[(S2, "2026-12-01", 50)],
            ),
            1,
        );
        let mut groups = Groups::default();
        let shared = share(
            &[
                at(0, "pc", "online", Some(&pc)),
                at(1, "vps", "online", Some(&vps)),
            ],
            &mut groups,
        );
        let text = serde_json::to_string(&shared).unwrap();
        for secret in ["0011223344556677", S1, S2, "session"] {
            assert!(!text.contains(secret), "{secret} in {text}");
        }
        // Two environments' accounts never share an id, though their real ids
        // are equal; ids agree between `all` and `each`.
        let ids: Vec<&str> = shared.all.accounts.iter().map(|a| a.id.as_str()).collect();
        assert_eq!(ids.len(), 2);
        assert_ne!(ids[0], ids[1]);
        assert_eq!(shared.each[0].slice.accounts[0].id, ids[0]);
        assert_eq!(shared.each[1].slice.accounts[0].id, ids[1]);
        assert!(
            shared
                .all
                .rows
                .iter()
                .all(|r| ids.contains(&r.account.as_str()))
        );
        // Each environment alone holds only its own account.
        for each in &shared.each {
            assert_eq!(each.slice.accounts.len(), 1);
            assert!(each.slice.accounts.iter().all(|a| a.env == each.name));
            assert!(
                each.slice
                    .rows
                    .iter()
                    .all(|r| r.account == each.slice.accounts[0].id)
            );
        }
    }

    #[test]
    fn a_report_is_bounded_and_cleaned() {
        let mut odd = report("a1", &[("2026-12-01", 5)], &[(S1, "2026-12-01", 5)]);
        odd.accounts[0].label = "work\u{202e}\nplan".into();
        odd.accounts.push(Account {
            id: "../../etc".into(),
            provider: "claude".into(),
            label: String::new(),
        });
        odd.accounts.push(Account {
            id: "other".into(),
            provider: "gemini".into(),
            label: String::new(),
        });
        let mut bad = odd.rows[0].clone();
        bad.day = "tomorrow".into();
        odd.rows.push(bad);
        let mut orphan = odd.rows[0].clone();
        orphan.account = "nobody".into();
        odd.rows.push(orphan);
        let mut huge = odd.rows[0].clone();
        huge.day = "2026-12-02".into();
        huge.input = u64::MAX;
        huge.cost_usd = Some(f64::NAN);
        odd.rows.push(huge);
        odd.sessions[0].session = "../secrets".into();
        odd.sessions.push(SessionRow {
            session: S2.into(),
            row: odd.rows[0].clone(),
        });
        let kept = checked(odd).unwrap();
        assert_eq!(kept.accounts.len(), 1);
        assert_eq!(kept.accounts[0].label, "work  plan");
        assert_eq!(kept.rows.len(), 2);
        assert_eq!(kept.rows[1].input, MAX_COUNT);
        assert_eq!(kept.rows[1].cost_usd, None);
        assert_eq!(kept.sessions.len(), 1);
        let many = report("a1", &[("2026-12-01", 1)], &[]);
        let mut many = many;
        many.rows = vec![many.rows[0].clone(); MAX_ROWS + 1];
        assert!(checked(many).is_err());
    }
}
