//! Model names for the model picker (#174): what each provider reports
//! itself, and a small fallback table for before it has reported anything.
//!
//! Providers report their models over the channels perch already speaks:
//! Claude Code in its `initialize` control response, Codex with
//! `model/list`, an ACP agent in its `session/new` result. Every string in
//! them is the provider's: ids are checked like a picked model, names are
//! clipped and stripped of control characters, and clients render both as
//! text only.

use std::ops::Not;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The most models kept from one report.
const MAX_MODELS: usize = 64;
/// The longest name kept, in characters.
const MAX_NAME: usize = 60;

/// One model a provider offers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelInfo {
    /// What perch passes on as the model (`--model`, Codex's `model`).
    pub id: String,
    /// The provider's own name for it, e.g. "Opus 5.5".
    pub name: String,
    /// The full model id an alias stands for ("opus" -> "claude-opus-5-5").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved: Option<String>,
    /// The reasoning efforts it takes, within the levels perch accepts for
    /// the provider; empty: not reported.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    /// The provider's default model.
    #[serde(default, skip_serializing_if = "Not::not")]
    pub default: bool,
    /// Listed apart by the provider (older models): named, not offered first.
    #[serde(default, skip_serializing_if = "Not::not")]
    pub more: bool,
}

/// FALLBACK ONLY: names for before a provider has reported its own list,
/// e.g. on the home composer of a daemon whose agents have not run yet.
/// `(provider, id, name, listed)`. Listed rows are offered in the picker;
/// the others only name an id. A bare alias carries no version: which model
/// it stands for is only known once the provider says so.
const FALLBACK: &[(&str, &str, &str, bool)] = &[
    ("claude", "claude-fable-5-2", "Fable 5.2", true),
    ("claude", "claude-opus-5-5", "Opus 5.5", true),
    ("claude", "claude-sonnet-5-5", "Sonnet 5.5", true),
    ("claude", "claude-haiku-5-5", "Haiku 5.5", true),
    ("claude", "fable", "Fable", false),
    ("claude", "opus", "Opus", false),
    ("claude", "sonnet", "Sonnet", false),
    ("claude", "haiku", "Haiku", false),
];

/// The fallback models perch offers for `provider` until it reports its own.
pub fn fallback(provider: &str) -> Vec<ModelInfo> {
    FALLBACK
        .iter()
        .filter(|(p, _, _, listed)| *p == provider && *listed)
        .map(|(_, id, name, _)| ModelInfo {
            id: (*id).into(),
            name: (*name).into(),
            resolved: None,
            efforts: Vec::new(),
            default: false,
            more: false,
        })
        .collect()
}

/// A model id perch would pass on: the rule `validate_model` applies.
fn id_ok(id: &str) -> bool {
    (1..=100).contains(&id.len())
        && !id.starts_with('-')
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-[]".contains(c))
}

/// A provider's name, as text fit for one line.
fn clean_name(name: &str) -> Option<String> {
    let name: String = name
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME)
        .collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

fn levels(values: impl Iterator<Item = String>, allowed: &[&str]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for level in values {
        if allowed.contains(&level.as_str()) && !out.contains(&level) {
            out.push(level);
        }
    }
    out
}

fn str_of<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// Claude Code's `initialize` response: `models` with `value`,
/// `resolvedModel`, `displayName` and `supportedEffortLevels`. Its entry
/// `default` is no model of its own: it marks the one it resolves to.
pub fn from_claude(response: &Value, efforts: &[&str]) -> Option<Vec<ModelInfo>> {
    let list = response.get("models")?.as_array()?;
    let default = list
        .iter()
        .find(|m| str_of(m, "value") == Some("default"))
        .and_then(|m| str_of(m, "resolvedModel"));
    let mut out: Vec<ModelInfo> = Vec::new();
    for m in list {
        let Some(id) = str_of(m, "value").filter(|id| *id != "default" && id_ok(id)) else {
            continue;
        };
        let Some(name) = str_of(m, "displayName").and_then(clean_name) else {
            continue;
        };
        if out.iter().any(|o| o.id == id) {
            continue;
        }
        let resolved = str_of(m, "resolvedModel")
            .filter(|r| id_ok(r) && *r != id)
            .map(String::from);
        let more = m.get("overflow").and_then(Value::as_bool) == Some(true);
        let levels = levels(
            m.get("supportedEffortLevels")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|l| l.as_str().map(String::from)),
            efforts,
        );
        out.push(ModelInfo {
            default: false,
            id: id.into(),
            name,
            resolved,
            efforts: levels,
            more,
        });
        if out.len() == MAX_MODELS {
            break;
        }
    }
    if let Some(default) = default
        && let Some(m) = out
            .iter_mut()
            .find(|m| !m.more && (m.resolved.as_deref() == Some(default) || m.id == default))
    {
        m.default = true;
    }
    Some(out)
}

/// Codex's `model/list` result: `data` with `model`, `displayName`,
/// `supportedReasoningEfforts`, `isDefault` and `hidden`.
pub fn from_codex(result: &Value, efforts: &[&str]) -> Option<Vec<ModelInfo>> {
    let list = result.get("data")?.as_array()?;
    let mut out: Vec<ModelInfo> = Vec::new();
    for m in list {
        if m.get("hidden").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let Some(id) = str_of(m, "model")
            .or_else(|| str_of(m, "id"))
            .filter(|id| id_ok(id))
        else {
            continue;
        };
        if out.iter().any(|o| o.id == id) {
            continue;
        }
        let name = str_of(m, "displayName")
            .and_then(clean_name)
            .unwrap_or_else(|| id.to_owned());
        let levels = levels(
            m.get("supportedReasoningEfforts")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|l| str_of(l, "reasoningEffort").map(String::from)),
            efforts,
        );
        out.push(ModelInfo {
            id: id.into(),
            name,
            resolved: None,
            efforts: levels,
            default: m.get("isDefault").and_then(Value::as_bool) == Some(true),
            more: false,
        });
        if out.len() == MAX_MODELS {
            break;
        }
    }
    Some(out)
}

/// An ACP agent's `session/new` `models`: `availableModels` with `modelId`
/// and `name`. perch doesn't switch an ACP agent's model, so these only
/// name the one it runs.
pub fn from_acp(models: &Value) -> Option<Vec<ModelInfo>> {
    let list = models.get("availableModels")?.as_array()?;
    let current = str_of(models, "currentModelId");
    let mut out: Vec<ModelInfo> = Vec::new();
    for m in list {
        let Some(id) = str_of(m, "modelId").filter(|id| id_ok(id)) else {
            continue;
        };
        if out.iter().any(|o| o.id == id) {
            continue;
        }
        let name = str_of(m, "name")
            .and_then(clean_name)
            .unwrap_or_else(|| id.to_owned());
        out.push(ModelInfo {
            id: id.into(),
            name,
            resolved: None,
            efforts: Vec::new(),
            default: current == Some(id),
            more: false,
        });
        if out.len() == MAX_MODELS {
            break;
        }
    }
    Some(out)
}

/// The name of model `id`: from what the provider reported, else from the
/// fallback table. None: perch knows no name, show the id.
pub fn name_of(provider: &str, id: &str, reported: &[ModelInfo]) -> Option<String> {
    // Claude's long-context variant, e.g. `claude-opus-5-5[1m]`.
    if let Some(base) = id.strip_suffix("[1m]") {
        return name_of(provider, base, reported).map(|name| format!("{name} (1M)"));
    }
    reported
        .iter()
        .find(|m| m.id == id)
        .or_else(|| reported.iter().find(|m| m.resolved.as_deref() == Some(id)))
        .map(|m| m.name.clone())
        .or_else(|| {
            FALLBACK
                .iter()
                .find(|(p, fid, _, _)| *p == provider && *fid == id)
                .map(|(_, _, name, _)| (*name).to_owned())
        })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const CLAUDE: &[&str] = &["low", "medium", "high", "xhigh", "max"];
    const CODEX: &[&str] = &["minimal", "low", "medium", "high", "xhigh"];

    #[test]
    fn claude_reports_names_versions_and_the_default() {
        let response = json!({"models": [
            {"value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)"},
            {"value": "opus", "resolvedModel": "claude-opus-5-5", "displayName": "Opus 5.5",
             "supportedEffortLevels": ["low", "max", "turbo"]},
            {"value": "haiku", "resolvedModel": "claude-haiku-5-5", "displayName": "Haiku\u{1b}[31m 5.5"},
            {"value": "--settings=x", "displayName": "Evil"},
            {"value": "claude-opus-5", "resolvedModel": "claude-opus-5", "displayName": "Opus 5", "overflow": true},
            {"value": "nameless"},
        ]});
        let models = from_claude(&response, CLAUDE).unwrap();
        let ids: Vec<_> = models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["opus", "haiku", "claude-opus-5"]);
        assert!(models[0].default && !models[1].default);
        assert_eq!(models[0].efforts, ["low", "max"]);
        assert_eq!(models[0].resolved.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(models[1].name, "Haiku[31m 5.5");
        assert!(models[2].more && models[2].resolved.is_none());
        assert_eq!(
            name_of("claude", "claude-opus-5-5", &models).as_deref(),
            Some("Opus 5.5")
        );
        assert_eq!(
            name_of("claude", "opus[1m]", &models).as_deref(),
            Some("Opus 5.5 (1M)")
        );
        // An older Claude Code reports no list: no names from it.
        assert!(from_claude(&json!({"commands": []}), CLAUDE).is_none());
    }

    #[test]
    fn codex_reports_visible_models_and_their_efforts() {
        let result = json!({"data": [
            {"id": "a", "model": "gpt-a", "displayName": "GPT-A", "isDefault": true,
             "supportedReasoningEfforts": [{"reasoningEffort": "low"}, {"reasoningEffort": "ultra"}]},
            {"id": "b", "model": "gpt-b", "displayName": "GPT-B", "hidden": true},
            {"id": "c", "model": "gpt c", "displayName": "Bad id"},
        ]});
        let models = from_codex(&result, CODEX).unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "gpt-a");
        assert_eq!(models[0].name, "GPT-A");
        assert!(models[0].default);
        assert_eq!(models[0].efforts, ["low"]);
    }

    #[test]
    fn acp_names_the_models_it_lists() {
        let models = from_acp(&json!({"currentModelId": "m1", "availableModels": [
            {"modelId": "m1", "name": "Model One"}, {"modelId": "m2"}]}))
        .unwrap();
        assert_eq!(models[0].name, "Model One");
        assert!(models[0].default);
        assert_eq!(models[1].name, "m2");
    }

    #[test]
    fn the_fallback_never_gives_an_alias_a_version() {
        assert_eq!(name_of("claude", "opus", &[]).as_deref(), Some("Opus"));
        assert_eq!(
            name_of("claude", "claude-sonnet-5-5", &[]).as_deref(),
            Some("Sonnet 5.5")
        );
        assert_eq!(name_of("codex", "opus", &[]), None);
        assert_eq!(name_of("claude", "claude-unknown-9", &[]), None);
        let listed: Vec<_> = fallback("claude").into_iter().map(|m| m.id).collect();
        assert_eq!(
            listed,
            [
                "claude-fable-5-2",
                "claude-opus-5-5",
                "claude-sonnet-5-5",
                "claude-haiku-5-5"
            ]
        );
        assert!(fallback("codex").is_empty());
    }
}
