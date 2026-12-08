//! Answering `usage_history` from the ledger (#220): the stored quarter
//! hours summed per day of the viewer, account, model and tier, with what
//! each row would cost at list prices.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};

use super::prices;
use super::scan::{BUCKET_MS, Counts, Provider, Tier};
use crate::proto::UtcOffset;

/// Offsets a client may send; a year of hourly changes is far more than any
/// zone needs.
const MAX_OFFSETS: usize = 512;
/// Offsets beyond any real zone are clamped.
const MAX_OFFSET_MINUTES: i32 = 18 * 60;

/// What the scan thread is doing, for the reply.
#[derive(Debug, Default, Clone)]
pub(crate) struct ScanState {
    pub running: bool,
    pub started_ms: Option<u64>,
    pub finished_ms: Option<u64>,
    pub error: Option<String>,
    /// A scan finished since the daemon started.
    pub done_once: bool,
}

/// The viewer's offset at `ms`: the last change at or before it, or the
/// earliest one given for times before them all.
fn offset_at(offsets: &[UtcOffset], ms: i64) -> i32 {
    let minutes = offsets
        .iter()
        .rev()
        .find(|o| o.from_ms <= ms)
        .or(offsets.first())
        .map_or(0, |o| o.minutes);
    minutes.clamp(-MAX_OFFSET_MINUTES, MAX_OFFSET_MINUTES)
}

/// The civil date of a day count since 1970-01-01.
fn civil(days: i64) -> (i64, u32, u32) {
    // Howard Hinnant's days_from_civil inverse.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// The viewer's day of `ms`, as `YYYY-MM-DD`.
pub(super) fn local_day(offsets: &[UtcOffset], ms: i64) -> String {
    let local = ms + i64::from(offset_at(offsets, ms)) * 60_000;
    let (y, m, d) = civil(local.div_euclid(86_400_000));
    format!("{y:04}-{m:02}-{d:02}")
}

type RowKey = (String, String, String, String);

/// The reply to `usage_history`. `configured` holds the ids of the accounts
/// the current config uses.
pub(crate) fn query(
    path: &Path,
    offsets: &[UtcOffset],
    since: Option<i64>,
    configured: &[String],
    scan: &ScanState,
) -> Result<Value, String> {
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("opening the usage history: {e}"))?;
    let _ = db.busy_timeout(std::time::Duration::from_secs(5));
    let mut offsets: Vec<UtcOffset> = offsets.iter().take(MAX_OFFSETS).copied().collect();
    offsets.sort_by_key(|o| o.from_ms);
    read(&db, &offsets, since, configured, scan)
        .map_err(|e| format!("reading the usage history: {e}"))
}

fn read(
    db: &Connection,
    offsets: &[UtcOffset],
    since: Option<i64>,
    configured: &[String],
    scan: &ScanState,
) -> rusqlite::Result<Value> {
    let mut accounts: Vec<Value> = Vec::new();
    let mut providers: HashMap<String, Provider> = HashMap::new();
    {
        let mut stmt =
            db.prepare("SELECT id, provider, label FROM usage_accounts ORDER BY provider, label")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (id, provider, label) = row?;
            let Some(p) = Provider::parse(&provider) else {
                continue;
            };
            providers.insert(id.clone(), p);
            accounts.push(json!({
                "id": id,
                "provider": provider,
                "label": label,
                "configured": configured.contains(&id),
            }));
        }
    }
    let first_bucket: Option<i64> =
        db.query_row("SELECT MIN(bucket) FROM usage_ledger", [], |r| r.get(0))?;
    let from_bucket = since.map_or(i64::MIN, |ms| ms.div_euclid(BUCKET_MS));
    let mut days: BTreeMap<RowKey, Counts> = BTreeMap::new();
    let mut models: BTreeSet<(Provider, String)> = BTreeSet::new();
    {
        let mut stmt = db.prepare(
            "SELECT bucket, account, model, tier, input, output, write_5m, write_1h,
                 write_other, cache_read, web_searches
             FROM usage_ledger WHERE bucket >= ?1",
        )?;
        let mut rows = stmt.query(params![from_bucket])?;
        while let Some(r) = rows.next()? {
            let bucket: i64 = r.get(0)?;
            let account: String = r.get(1)?;
            let model: String = r.get(2)?;
            let tier: String = r.get(3)?;
            let n = |i: usize| -> rusqlite::Result<u64> { Ok(r.get::<_, i64>(i)?.max(0) as u64) };
            let counts = Counts {
                input: n(4)?,
                output: n(5)?,
                write_5m: n(6)?,
                write_1h: n(7)?,
                write_other: n(8)?,
                read: n(9)?,
                web_searches: n(10)?,
            };
            if let Some(p) = providers.get(&account) {
                models.insert((*p, model.clone()));
            }
            let day = local_day(offsets, bucket.saturating_mul(BUCKET_MS));
            days.entry((day, account, model, tier))
                .or_default()
                .add(&counts);
        }
    }
    let rows: Vec<Value> = days
        .into_iter()
        .map(|((day, account, model, tier), c)| {
            let cost = providers
                .get(&account)
                .and_then(|p| prices::cost(*p, &model, Tier::parse(&tier), &c));
            json!({
                "day": day,
                "account": account,
                "model": model,
                "tier": tier,
                "input": c.input,
                "output": c.output,
                "cache_write_5m": c.write_5m,
                "cache_write_1h": c.write_1h,
                "cache_write_other": c.write_other,
                "cache_read": c.read,
                "web_searches": c.web_searches,
                "cost_usd": cost,
            })
        })
        .collect();
    let since_ms = first_bucket.map(|b| b.saturating_mul(BUCKET_MS));
    let unpriced: Vec<&String> = models
        .iter()
        .filter(|(p, m)| !prices::known(*p, m))
        .map(|(_, m)| m)
        .collect();
    Ok(json!({
        "ok": true,
        "rows": rows,
        "accounts": accounts,
        "since": since_ms.map(|ms| local_day(offsets, ms)),
        "since_ms": since_ms,
        "scan": {
            "running": scan.running,
            "started_ms": scan.started_ms,
            "finished_ms": scan.finished_ms,
            "done_once": scan.done_once,
            "error": scan.error,
        },
        "prices": {
            "checked": prices::CHECKED,
            "sources": prices::SOURCES,
        },
        "models": models.iter().map(|(p, m)| json!({
            "provider": p.name(),
            "model": m,
            "priced": prices::known(*p, m),
        })).collect::<Vec<_>>(),
        "unpriced_models": unpriced,
    }))
}
