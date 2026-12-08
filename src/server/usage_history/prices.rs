//! What the counted tokens would cost at the providers' list prices (#220).
//!
//! Every number comes from the provider's own pricing page, checked on
//! `CHECKED`; nothing is derived from a similar model. A model that is not
//! here costs "unknown" and its tokens still count. Prices are US dollars per
//! million tokens.
//!
//! Sources, checked 2026-12-08:
//! - Anthropic: <https://platform.claude.com/docs/en/about-claude/pricing>
//!   (model table, cache multipliers, fast mode, data residency, long
//!   context, web search) and the model ids on
//!   <https://platform.claude.com/docs/en/about-claude/model-deprecations>.
//! - OpenAI: <https://developers.openai.com/api/docs/pricing> (Standard
//!   tier, short and long context).

use super::scan::{Counts, Provider, Tier};

/// The day the table was compared with the pages below.
pub(super) const CHECKED: &str = "2026-12-08";
pub(super) const SOURCES: [&str; 2] = [
    "https://platform.claude.com/docs/en/about-claude/pricing",
    "https://developers.openai.com/api/docs/pricing",
];

/// One price row: per million tokens. `None` where the page lists no price.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Rates {
    pub input: f64,
    pub output: f64,
    pub write_5m: Option<f64>,
    pub write_1h: Option<f64>,
    pub read: Option<f64>,
}

const fn rates(input: f64, write_5m: f64, write_1h: f64, read: f64, output: f64) -> Rates {
    Rates {
        input,
        output,
        write_5m: Some(write_5m),
        write_1h: Some(write_1h),
        read: Some(read),
    }
}

/// How a Claude model is priced beyond its base row.
struct ClaudeModel {
    id: &'static str,
    base: Rates,
    /// Fast mode input and output (`usage.speed == "fast"`); caching
    /// multipliers apply on top, with the model's own cache hit multiplier.
    fast: Option<(f64, f64)>,
    /// The cache hit multiplier of the base input price.
    hit: f64,
    /// Prompts over 100,000 tokens (Claude Haiku 5.5 only).
    long: Option<Rates>,
    /// Long prompts are billed at the base row: the 1M context is standard
    /// priced (Claude 4.6 and later), or the model's window is 200K and
    /// every prompt over 100K still fits the base row.
    long_is_base: bool,
    /// `inference_geo: "us"` costs 1.1x (Claude 4.6 and later).
    geo: bool,
}

/// Anthropic's Claude API rates, from the model pricing table.
const CLAUDE: &[ClaudeModel] = &[
    ClaudeModel {
        id: "claude-fable-5-2",
        base: rates(8.0, 10.0, 16.0, 0.20, 40.0),
        fast: Some((16.0, 80.0)),
        hit: 0.025,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-mythos-5-2",
        base: rates(8.0, 10.0, 16.0, 0.20, 40.0),
        fast: Some((16.0, 80.0)),
        hit: 0.025,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-fable-5-1",
        base: rates(10.0, 12.50, 20.0, 0.25, 50.0),
        fast: None,
        hit: 0.025,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-mythos-5-1",
        base: rates(10.0, 12.50, 20.0, 0.25, 50.0),
        fast: None,
        hit: 0.025,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-fable-5",
        base: rates(10.0, 12.50, 20.0, 1.0, 50.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-mythos-5",
        base: rates(10.0, 12.50, 20.0, 1.0, 50.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-opus-5-5",
        base: rates(4.0, 5.0, 8.0, 0.20, 20.0),
        fast: Some((8.0, 40.0)),
        hit: 0.05,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-opus-5",
        base: rates(5.0, 6.25, 10.0, 0.50, 25.0),
        fast: Some((10.0, 50.0)),
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-opus-4-8",
        base: rates(5.0, 6.25, 10.0, 0.50, 25.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-opus-4-7",
        base: rates(5.0, 6.25, 10.0, 0.50, 25.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-opus-4-6",
        base: rates(5.0, 6.25, 10.0, 0.50, 25.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-opus-4-5",
        base: rates(5.0, 6.25, 10.0, 0.50, 25.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: false,
    },
    ClaudeModel {
        id: "claude-opus-4-1",
        base: rates(15.0, 18.75, 30.0, 1.50, 75.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: false,
    },
    ClaudeModel {
        id: "claude-opus-4",
        base: rates(15.0, 18.75, 30.0, 1.50, 75.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: false,
    },
    ClaudeModel {
        id: "claude-sonnet-5-5",
        base: rates(2.0, 2.50, 4.0, 0.10, 10.0),
        fast: None,
        hit: 0.05,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-sonnet-5",
        base: rates(2.0, 2.50, 4.0, 0.20, 10.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: true,
    },
    ClaudeModel {
        id: "claude-sonnet-4-6",
        base: rates(3.0, 3.75, 6.0, 0.30, 15.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: true,
    },
    // Sonnet 4.5 and 4 had a 1M context beta priced higher over 200K that
    // the page no longer lists: a long prompt there has no known price.
    ClaudeModel {
        id: "claude-sonnet-4-5",
        base: rates(3.0, 3.75, 6.0, 0.30, 15.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: false,
        geo: false,
    },
    ClaudeModel {
        id: "claude-sonnet-4",
        base: rates(3.0, 3.75, 6.0, 0.30, 15.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: false,
        geo: false,
    },
    ClaudeModel {
        id: "claude-haiku-5-5",
        base: rates(0.10, 0.125, 0.20, 0.01, 0.50),
        fast: None,
        hit: 0.1,
        long: Some(rates(0.50, 0.625, 1.0, 0.05, 2.50)),
        long_is_base: false,
        geo: true,
    },
    ClaudeModel {
        id: "claude-haiku-4-5",
        base: rates(1.0, 1.25, 2.0, 0.10, 5.0),
        fast: None,
        hit: 0.1,
        long: None,
        long_is_base: true,
        geo: false,
    },
];

/// Web search on the Claude API: $10 per 1,000 searches.
const WEB_SEARCH_USD: f64 = 10.0 / 1000.0;
/// The data residency multiplier for US-only inference.
const GEO_US: f64 = 1.1;

/// OpenAI Standard tier: (model, short context, long context). Short is up to
/// 272K input tokens. `write_5m` holds the 30 minute write and `write_1h` the
/// 12 hour write; Codex logs don't say which a write was, so a write costs
/// "unknown" (see `cost`).
const OPENAI: &[(&str, Rates, Rates)] = &[
    (
        "gpt-6.2-astra",
        rates(8.0, 10.0, 20.0, 0.40, 40.0),
        rates(16.0, 20.0, 40.0, 0.80, 60.0),
    ),
    (
        "gpt-6.2-sol",
        rates(2.0, 2.50, 5.0, 0.10, 10.0),
        rates(4.0, 5.0, 10.0, 0.20, 15.0),
    ),
    (
        "gpt-6-astra",
        rates(10.0, 12.50, 25.0, 1.0, 50.0),
        rates(20.0, 25.0, 50.0, 2.0, 75.0),
    ),
    (
        "gpt-6.1-sol",
        rates(2.0, 2.50, 5.0, 0.10, 10.0),
        rates(4.0, 5.0, 10.0, 0.20, 15.0),
    ),
    (
        "gpt-6.1-terra",
        rates(1.0, 1.25, 2.50, 0.05, 5.0),
        rates(2.0, 2.50, 5.0, 0.10, 7.50),
    ),
    (
        "gpt-6-luna",
        rates(0.10, 0.125, 0.25, 0.01, 0.50),
        rates(0.20, 0.25, 0.50, 0.02, 0.75),
    ),
    (
        "gpt-6-sol",
        rates(2.0, 2.50, 5.0, 0.20, 10.0),
        rates(4.0, 5.0, 10.0, 0.40, 15.0),
    ),
    (
        "gpt-5.6-sol",
        rates(5.0, 6.25, 12.50, 0.50, 30.0),
        rates(10.0, 12.50, 25.0, 1.0, 45.0),
    ),
    (
        "gpt-5.6-terra",
        rates(2.0, 2.50, 5.0, 0.20, 12.0),
        rates(4.0, 5.0, 10.0, 0.40, 18.0),
    ),
    (
        "gpt-5.6-luna",
        rates(0.20, 0.25, 0.50, 0.02, 1.20),
        rates(0.40, 0.50, 1.0, 0.04, 1.80),
    ),
];

/// A model id without a trailing `-YYYYMMDD` snapshot date: the dated id
/// names the same model (`claude-sonnet-4-5-20250929`).
fn undated(model: &str) -> &str {
    match model.rsplit_once('-') {
        Some((base, date)) if date.len() == 8 && date.bytes().all(|b| b.is_ascii_digit()) => base,
        _ => model,
    }
}

fn claude_model(model: &str) -> Option<&'static ClaudeModel> {
    let id = undated(model);
    CLAUDE.iter().find(|m| m.id == id)
}

/// Whether the table has a price for `model` at all.
pub(super) fn known(provider: Provider, model: &str) -> bool {
    match provider {
        Provider::Claude => claude_model(model).is_some(),
        Provider::Codex => OPENAI.iter().any(|(id, ..)| *id == model),
    }
}

/// The rates a request of `model` in `tier` was billed at, or None.
fn claude_rates(model: &str, tier: Tier) -> Option<(Rates, f64)> {
    let m = claude_model(model)?;
    let mut r = if tier.long && !m.long_is_base {
        m.long?
    } else {
        m.base
    };
    if tier.fast {
        // Fast mode has its own input and output price; the cache multipliers
        // apply on top of the fast input price. Not listed for long Haiku.
        let (input, output) = m.fast?;
        r = Rates {
            input,
            output,
            write_5m: Some(input * 1.25),
            write_1h: Some(input * 2.0),
            read: Some(input * m.hit),
        };
    }
    let mut factor = 1.0;
    if tier.us && m.geo {
        factor = GEO_US;
    }
    Some((r, factor))
}

fn openai_rates(model: &str, tier: Tier) -> Option<Rates> {
    // Codex logs carry no service tier: the rows are priced as Standard. A
    // fast or US request has no price here.
    if tier.fast || tier.us {
        return None;
    }
    OPENAI
        .iter()
        .find(|(id, ..)| *id == model)
        .map(|(_, short, long)| if tier.long { *long } else { *short })
}

/// The API-equivalent cost in USD of `counts`, or None when any counted
/// token has no listed price.
pub(super) fn cost(provider: Provider, model: &str, tier: Tier, counts: &Counts) -> Option<f64> {
    let (r, factor, unknown_ttl) = match provider {
        Provider::Claude => {
            let (r, factor) = claude_rates(model, tier)?;
            (r, factor, None)
        }
        // A Codex cache write doesn't say whether it was a 30 minute or a
        // 12 hour write, which cost differently.
        Provider::Codex => (openai_rates(model, tier)?, 1.0, None),
    };
    let part = |count: u64, rate: Option<f64>| -> Option<f64> {
        if count == 0 {
            return Some(0.0);
        }
        rate.map(|rate| count as f64 * rate)
    };
    let tokens = part(counts.input, Some(r.input))?
        + part(counts.output, Some(r.output))?
        + part(counts.write_5m, r.write_5m)?
        + part(counts.write_1h, r.write_1h)?
        + part(counts.write_other, unknown_ttl)?
        + part(counts.read, r.read)?;
    let searches = match provider {
        Provider::Claude => counts.web_searches as f64 * WEB_SEARCH_USD,
        Provider::Codex => part(counts.web_searches, None)?,
    };
    let usd = tokens / 1e6 * factor + searches;
    Some((usd * 1e6).round() / 1e6)
}
