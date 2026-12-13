//! Daemon settings from the app (#173): the keys of config.toml a client may
//! read and change, each with its own check. Config names programs the daemon
//! runs, so a change is code execution: it needs a full-scope device and is
//! refused inside a pane (the caller checks both, as for every request in
//! `Request::refused_in_pane`). Secrets never go back to a client: the small
//! model's API key is write-only and only "set or not" is reported.
//!
//! Keys left out on purpose stay file-only: `[server] listen`,
//! `allowed_hosts`, `allowed_origins`, `tailscale`, `tailscale_https_port`
//! and `[connector]` (they open the listener wider or name a program, and
//! remote access is only changed by a local caller), `[dictation] command`
//! and `models_dir` (no client may change what runs) and `[chats] dir`.

use std::collections::BTreeMap;
use std::path::PathBuf;

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

use super::state::Server;
use crate::config::Config;

/// The file the small model's API key is kept in, next to config.toml.
const KEY_FILE: &str = "small-model.key";
/// The write-only pseudo key for that API key.
const API_KEY: &str = "small_model.api_key";
const MAX_TEXT: usize = 1024;

#[derive(Clone, Copy)]
enum Kind {
    Bool,
    /// A whole number in this range, both ends included.
    Int(u64, u64),
    Choice(&'static [&'static str]),
    /// One line; "" clears it, so the default applies.
    Text(fn(&str) -> Result<(), String>),
    /// A list of short items, each checked, at most this many.
    List(fn(&str) -> Result<(), String>, usize),
    /// The name of an enabled preset; `true`: one that starts an agent.
    Preset(bool),
}

struct Spec {
    key: &'static str,
    kind: Kind,
    /// Read where it is used, so a change applies at once. Otherwise it is
    /// read at daemon start and applies after a restart.
    live: bool,
}

/// Every key, its check, and the `Config` field it is, in one list: reading,
/// assigning and copying the running value all come from it.
macro_rules! settings {
    ($( $key:literal => $($field:ident).+ : $kind:expr, $live:expr; )*) => {
        const SPECS: &[Spec] = &[$(Spec { key: $key, kind: $kind, live: $live }),*];

        /// The value of each key, as a client sees it.
        fn values(cfg: &Config) -> serde_json::Map<String, Value> {
            let mut out = serde_json::Map::new();
            $( out.insert($key.into(), serde_json::to_value(&cfg.$($field).+).unwrap_or(Value::Null)); )*
            out
        }

        /// Set `key` on `cfg`; null is its default.
        fn assign(cfg: &mut Config, key: &str, value: Value) -> Result<()> {
            match key {
                $( $key => {
                    cfg.$($field).+ = if value.is_null() {
                        Config::default().$($field).+
                    } else {
                        serde_json::from_value(value)
                            .with_context(|| format!("{} has the wrong type", $key))?
                    };
                } )*
                _ => bail!("{} is not a setting", clean(key)),
            }
            Ok(())
        }

        /// Copy `key` from the config on disk into the running one.
        fn copy(key: &str, from: &Config, to: &mut Config) {
            match key {
                $( $key => to.$($field).+ = from.$($field).+.clone(), )*
                _ => {}
            }
        }
    };
}

settings! {
    "small_model.provider" => small_model.provider: Kind::Choice(&["anthropic", "openai", "openrouter", "compatible"]), true;
    "small_model.model" => small_model.model: Kind::Text(model_name), true;
    "small_model.base_url" => small_model.base_url: Kind::Text(base_url), true;
    "small_model.allow_loopback_http" => small_model.allow_loopback_http: Kind::Bool, true;
    "small_model.thread_titles" => small_model.thread_titles: Kind::Bool, true;

    "default_preset" => default_preset: Kind::Preset(false), true;
    "scrollback" => scrollback: Kind::Int(100, 1_000_000), true;
    "inherit_cwd" => inherit_cwd: Kind::Bool, true;
    "close_on_clean_exit" => close_on_clean_exit: Kind::Bool, true;

    // The Claude settings perch writes at start carry these two as well.
    "agents.enabled" => agents.enabled: Kind::Bool, false;
    "agents.ask_before_spawn" => agents.ask_before_spawn: Kind::Bool, false;
    "agents.preset" => agents.preset: Kind::Preset(true), true;
    "agents.max_agents" => agents.max_agents: Kind::Int(1, 100), true;
    "agents.max_per_workspace" => agents.max_per_workspace: Kind::Int(1, 50), true;
    "agents.max_depth" => agents.max_depth: Kind::Int(0, 10), true;
    "agents.control_any" => agents.control_any: Kind::Bool, true;
    "agents.fallback" => agents.fallback: Kind::List(provider, 3), true;
    "agents.auto_resume" => agents.auto_resume: Kind::Bool, true;
    "agents.resume_margin_secs" => agents.resume_margin_secs: Kind::Int(30, 3600), true;
    "agents.handoff_at" => agents.handoff_at: Kind::Int(0, 100), true;
    "agents.settle_after_days" => agents.settle_after_days: Kind::Int(0, 3650), true;
    "agents.archive_after_days" => agents.archive_after_days: Kind::Int(0, 3650), true;
    "agents.room_turns" => agents.room_turns: Kind::Int(0, 20), true;
    "agents.auto_title" => agents.auto_title: Kind::Bool, true;
    "agents.home" => agents.home: Kind::Bool, true;
    "agents.home_wakes" => agents.home_wakes: Kind::Bool, true;
    "agents.home_approval_minutes" => agents.home_approval_minutes: Kind::Int(1, 1440), true;
    "agents.home_morning" => agents.home_morning: Kind::Text(home_time), true;
    "agents.thread_access" => agents.thread_access: Kind::Bool, true;
    "agents.thread_access_archived" => agents.thread_access_archived: Kind::Bool, true;
    "agents.trust_all_folders" => agents.trust_all_folders: Kind::Bool, true;

    "rings.on_idle" => rings.on_idle: Kind::Bool, true;
    "rings.idle_secs" => rings.idle_secs: Kind::Int(1, 3600), true;
    "rings.agents" => rings.agents: Kind::List(word, 32), true;
    "notify.command" => notify.command: Kind::Text(shell_line), true;

    "schedules.max_concurrent" => schedules.max_concurrent: Kind::Int(1, 20), true;
    "schedules.missed_grace_secs" => schedules.missed_grace_secs: Kind::Int(0, 86_400), true;
    "watchers.max_concurrent" => watchers.max_concurrent: Kind::Int(1, 20), true;
    "watchers.gh" => watchers.gh: Kind::Text(program), true;
    "worktrees.dir" => worktrees.dir: Kind::Text(folder), true;
    "worktrees.env_keys" => worktrees.env_keys: Kind::List(env_key, 64), true;
    "scratch.keep_days" => scratch.keep_days: Kind::Int(0, 3650), true;
    "scratch.max_mb" => scratch.max_mb: Kind::Int(1, 1_048_576), true;

    // Read once when the daemon starts.
    "server.max_upload_mb" => server.max_upload_mb: Kind::Int(1, 10_240), false;
    "server.max_download_mb" => server.max_download_mb: Kind::Int(1, 10_240), false;
    "server.exit_when_empty" => server.exit_when_empty: Kind::Bool, false;
    "dictation.enabled" => dictation.enabled: Kind::Bool, false;
    "dictation.max_seconds" => dictation.max_seconds: Kind::Int(5, 600), false;
}

impl Server {
    /// `settings` (#173): every key a client may set, with its value on
    /// disk and whether it waits for a restart. No secret values.
    pub(super) fn settings_status(&self) -> Value {
        let disk = match self.read_config_file() {
            Ok(cfg) => cfg,
            Err(error) => return json!({"ok": false, "error": format!("{error:#}")}),
        };
        let mut shown = values(&disk);
        // Compared with the file, not the running config: `serve --keep`
        // changes `exit_when_empty` at start without it being a change.
        let restart: Vec<&str> = self
            .settings_at_start
            .iter()
            .filter(|(key, before)| shown.get(**key) != Some(*before))
            .map(|(key, _)| *key)
            .collect();
        let key = &disk.small_model.api_key_file;
        shown.insert(
            API_KEY.into(),
            json!(match key {
                None => "none",
                Some(path) if *path == self.key_file() => "set",
                Some(_) => "file",
            }),
        );
        let presets: Vec<&str> = disk
            .presets
            .iter()
            .filter(|p| !p.disabled)
            .map(|p| p.name.as_str())
            .collect();
        let agent_presets: Vec<&str> = disk
            .presets
            .iter()
            .filter(|p| !p.disabled && p.agent.is_some())
            .map(|p| p.name.as_str())
            .collect();
        json!({
            "ok": true,
            "values": shown,
            "restart": restart,
            "presets": presets,
            "agent_presets": agent_presets,
            "small_model_problem": super::small_model::problem(&disk.small_model),
        })
    }

    /// `settings_set` (#173): change keys in config.toml in place, comments
    /// and unknown keys kept, then in the running daemon where they are read
    /// live. All or nothing: one bad value changes nothing. Returns whether
    /// the stored API key was dropped because the endpoint changed.
    pub(super) fn settings_set(&mut self, changes: BTreeMap<String, Value>) -> Result<bool> {
        ensure!(!changes.is_empty(), "nothing to change");
        ensure!(changes.len() <= SPECS.len() + 1, "too many changes");
        let _config = crate::config::config_write_lock(&self.config_file)?;
        let mut cfg = self.read_config_file()?;
        let endpoint = |c: &Config| (c.small_model.provider, c.small_model.base_url.clone());
        let endpoint_before = endpoint(&cfg);
        let before = values(&cfg);
        let mut edits: Vec<(&str, Option<toml_edit::Value>)> = Vec::new();
        let mut api_key = None;
        for (key, value) in changes {
            if key == API_KEY {
                api_key = Some(api_key_change(value)?);
                continue;
            }
            let Some(spec) = SPECS.iter().find(|s| s.key == key) else {
                bail!("{} is not a setting", clean(&key));
            };
            let value = check(spec, value, &cfg)?;
            edits.push((spec.key, toml_value(&value)));
            assign(&mut cfg, spec.key, value)?;
        }
        // A key belongs to the endpoint it was given for: a new provider or
        // base URL without a new key in the same change drops the stored one,
        // so it is never sent to a host it wasn't meant for.
        let dropped = api_key.is_none()
            && endpoint(&cfg) != endpoint_before
            && cfg.small_model.api_key_file.is_some();
        if dropped {
            api_key = Some(None);
        }
        let key_file = self.key_file();
        if let Some(key) = &api_key {
            let path = key_file.display().to_string();
            edits.push((
                "small_model.api_key_file",
                key.as_ref().map(|_| path.as_str().into()),
            ));
        }
        // A new key is staged next to the old one and swapped in only once
        // config.toml is saved, so a failed save changes neither.
        let staged = match &api_key {
            Some(Some(key)) => {
                let staged = key_file.with_extension(format!("key.{}.new", std::process::id()));
                crate::config::write_atomic(&staged, &format!("{key}\n"), true)?;
                Some(staged)
            }
            _ => None,
        };
        let saved = match crate::config::edit_file(&self.config_file, &edits) {
            Ok(saved) => saved,
            Err(error) => {
                if let Some(staged) = &staged {
                    let _ = std::fs::remove_file(staged);
                }
                return Err(error);
            }
        };
        match (&api_key, &staged) {
            (Some(Some(_)), Some(staged)) => std::fs::rename(staged, &key_file)
                .with_context(|| format!("saving {}", key_file.display()))?,
            (Some(None), _) => {
                let _ = std::fs::remove_file(&key_file);
            }
            _ => {}
        }
        for (key, _) in &edits {
            match SPECS.iter().find(|s| s.key == *key) {
                Some(spec) if spec.live => copy(key, &saved, &mut self.cfg),
                Some(spec) => {
                    let was = before.get(spec.key).cloned().unwrap_or(Value::Null);
                    self.settings_at_start.entry(spec.key).or_insert(was);
                }
                None => {}
            }
        }
        if api_key.is_some() {
            self.cfg.small_model.api_key_file = saved.small_model.api_key_file.clone();
        }
        self.apply_continue_at();
        self.publish_state();
        Ok(dropped)
    }

    fn key_file(&self) -> PathBuf {
        self.config_file.with_file_name(KEY_FILE)
    }
}

/// The checked value of one change, or why it is refused. `cfg` is the
/// config on disk, for preset names.
fn check(spec: &Spec, value: Value, cfg: &Config) -> Result<Value> {
    let key = spec.key;
    if value.is_null() {
        return Ok(value);
    }
    let fail = |why: String| anyhow::anyhow!("{key}: {why}");
    Ok(match spec.kind {
        Kind::Bool => {
            ensure!(value.is_boolean(), "{key} is on or off");
            value
        }
        Kind::Int(min, max) => {
            let n = value.as_u64().filter(|n| (min..=max).contains(n));
            ensure!(n.is_some(), "{key} is a whole number from {min} to {max}");
            value
        }
        Kind::List(ok, most) => {
            let items = value
                .as_array()
                .context("expected a list")
                .map_err(|e| fail(e.to_string()))?;
            ensure!(items.len() <= most, "{key} has at most {most} items");
            let mut out = Vec::new();
            for item in items {
                let text = item.as_str().map(str::trim).unwrap_or_default();
                ensure!(
                    !text.is_empty() && text.len() <= 128 && !text.chars().any(char::is_control),
                    "{key}: each item is a short line of text"
                );
                ok(text).map_err(fail)?;
                if !out.contains(&text) {
                    out.push(text);
                }
            }
            json!(out)
        }
        Kind::Preset(agent) => {
            let name = value.as_str().unwrap_or_default();
            let preset = cfg.presets.iter().find(|p| p.name == name && !p.disabled);
            ensure!(
                preset.is_some_and(|p| !agent || p.agent.is_some()),
                "{key}: {} is not an enabled {}preset",
                clean(name),
                if agent { "agent " } else { "" }
            );
            value
        }
        Kind::Choice(options) => {
            let text = value.as_str().unwrap_or_default();
            ensure!(
                options.contains(&text),
                "{key} is one of {}",
                options.join(", ")
            );
            value
        }
        Kind::Text(ok) => {
            let text = value
                .as_str()
                .context("expected text")
                .map_err(|e| fail(e.to_string()))?;
            let text = text.trim();
            if text.is_empty() {
                return Ok(Value::Null);
            }
            ensure!(
                text.len() <= MAX_TEXT && !text.chars().any(char::is_control),
                "{key} is one line of at most {MAX_TEXT} bytes"
            );
            ok(text).map_err(fail)?;
            json!(text)
        }
    })
}

/// The TOML for a checked value; `None` removes the key.
fn toml_value(value: &Value) -> Option<toml_edit::Value> {
    Some(match value {
        Value::Bool(b) => (*b).into(),
        Value::Number(n) => n.as_i64()?.into(),
        Value::String(s) => s.as_str().into(),
        Value::Array(items) => items
            .iter()
            .filter_map(Value::as_str)
            .collect::<toml_edit::Array>()
            .into(),
        _ => return None,
    })
}

/// The API key to keep, or `None` to remove it.
fn api_key_change(value: Value) -> Result<Option<String>> {
    let key = match value {
        Value::Null => return Ok(None),
        Value::String(key) => key.trim().to_owned(),
        _ => bail!("the API key is text"),
    };
    if key.is_empty() {
        return Ok(None);
    }
    ensure!(
        key.len() <= 4096 && key.bytes().all(|b| b.is_ascii_graphic()),
        "that is not an API key: no spaces, at most 4096 characters"
    );
    Ok(Some(key))
}

/// A setting key or value echoed in an error, without control characters.
fn clean(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(80).collect()
}

fn home_time(value: &str) -> Result<(), String> {
    if value == "off"
        || (value.len() == 5
            && value.as_bytes()[2] == b':'
            && value.split_once(':').is_some_and(|(h, m)| {
                [h, m].iter().all(|v| v.bytes().all(|c| c.is_ascii_digit())) && h < "24" && m < "60"
            }))
    {
        Ok(())
    } else {
        Err("Use HH:MM for the morning slot, or enter off.".into())
    }
}

fn model_name(model: &str) -> Result<(), String> {
    (model.len() <= 256)
        .then_some(())
        .ok_or_else(|| "a model name is at most 256 characters".into())
}

fn base_url(url: &str) -> Result<(), String> {
    super::small_model::compatible_base(url)
        .then_some(())
        .ok_or_else(|| {
            "use https://, or http:// to 127.0.0.1 or [::1], without a user, query or fragment"
                .into()
        })
}

/// An agent provider perch can continue a thread on.
fn provider(name: &str) -> Result<(), String> {
    super::agent::PROVIDERS
        .contains(&name)
        .then_some(())
        .ok_or_else(|| format!("{} is not a provider", clean(name)))
}

/// A process name: letters, digits and `._+-`.
fn word(text: &str) -> Result<(), String> {
    (text.len() <= 64
        && text
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c)))
    .then_some(())
    .ok_or_else(|| format!("{} is not a process name", clean(text)))
}

/// An environment variable name, like `DATABASE_URL`.
fn env_key(text: &str) -> Result<(), String> {
    let mut chars = text.chars();
    (chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_'))
    .then_some(())
    .ok_or_else(|| format!("{} is not a variable name", clean(text)))?;
    // Never taken from a .env anyway: refuse it here so the list says so.
    if super::worktree_env::reserved_key(text) {
        return Err(format!(
            "{text} picks what code runs, so perch never takes it from a .env"
        ));
    }
    Ok(())
}

/// A program: a bare name found on PATH, or an absolute path.
fn program(text: &str) -> Result<(), String> {
    let bare = text
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c));
    let absolute = text.starts_with('/') && !text.contains(char::is_whitespace);
    (bare || absolute)
        .then_some(())
        .ok_or_else(|| "a program name, or an absolute path without spaces".into())
}

/// A folder: absolute, or relative inside the repository without `..`.
fn folder(text: &str) -> Result<(), String> {
    let path = std::path::Path::new(text);
    path.components()
        .all(|c| !matches!(c, std::path::Component::ParentDir))
        .then_some(())
        .ok_or_else(|| "a folder without ..".into())
}

/// A shell command line (the daemon runs it on every ring).
fn shell_line(text: &str) -> Result<(), String> {
    (!text.contains('\0'))
        .then_some(())
        .ok_or_else(|| "a command line".into())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::auth::Scope;
    use crate::proto::{ClientMsg, Request};
    use crate::server::agent_panes::tests::Harness;
    use crate::server::remote::access;

    const HAND_WRITTEN: &str = "# my perch config\ndefault_preset = \"fake-agent\"\n\n\
        [small_model]\n# a cheap model for titles\nmodel = \"old\" # keep this note\n\
        future_key = 7\n\n[agents]\nmax_agents = 3\n";

    fn set(h: &mut Harness, values: Value) -> Value {
        let req = json!({"op": "settings_set", "values": values});
        h.server.request(serde_json::from_value(req).unwrap())
    }

    fn harness(name: &str) -> Harness {
        let h = Harness::new(name);
        fs::write(&h.server.config_file, HAND_WRITTEN).unwrap();
        h
    }

    #[test]
    fn the_home_switch_is_unset_on_or_off() {
        let mut h = harness("settings-home");
        let shown = h.server.request(Request::Settings);
        assert_eq!(shown["values"]["agents.home"], Value::Null, "{shown}");
        let reply = set(&mut h, json!({"agents.home": false}));
        assert_eq!(reply["values"]["agents.home"], false, "{reply}");
        assert_eq!(h.server.cfg.agents.home, Some(false));
        assert!(
            fs::read_to_string(&h.server.config_file)
                .unwrap()
                .contains("home = false")
        );
        assert_eq!(set(&mut h, json!({"agents.home": null}))["ok"], true);
        assert_eq!(h.server.cfg.agents.home, None);
        assert!(
            !fs::read_to_string(&h.server.config_file)
                .unwrap()
                .contains("home =")
        );
        assert_ne!(set(&mut h, json!({"agents.home": "yes"}))["ok"], true);
    }

    #[test]
    fn a_change_keeps_comments_unknown_keys_and_applies_at_once() {
        let mut h = harness("settings-keep");
        let reply = set(
            &mut h,
            json!({
                "small_model.provider": "compatible",
                "small_model.model": "small-1",
                "small_model.base_url": "http://127.0.0.1:11434/v1",
                "small_model.allow_loopback_http": true,
                "small_model.thread_titles": true,
            }),
        );
        assert_eq!(reply["ok"], true, "{reply}");
        assert_eq!(reply["values"]["small_model.model"], "small-1");
        assert_eq!(reply["small_model_problem"], Value::Null, "{reply}");
        let text = fs::read_to_string(&h.server.config_file).unwrap();
        for kept in [
            "# my perch config",
            "# a cheap model for titles",
            "model = \"small-1\" # keep this note",
            "future_key = 7",
            "max_agents = 3",
        ] {
            assert!(text.contains(kept), "{kept} lost:\n{text}");
        }
        // The running daemon has it without a restart.
        let status = h.server.request(Request::SmallModelStatus);
        assert_eq!(status["enabled"], true, "{status}");
        assert_eq!(status["model"], "small-1");
        assert!(h.server.cfg.small_model.thread_titles);
        // Null is the default again: the key goes, its neighbours stay.
        assert_eq!(
            set(&mut h, json!({"small_model.base_url": null}))["ok"],
            true
        );
        let text = fs::read_to_string(&h.server.config_file).unwrap();
        assert!(!text.contains("base_url"), "{text}");
        assert!(text.contains("future_key = 7"), "{text}");
        assert_eq!(h.server.cfg.small_model.base_url, None);
    }

    #[test]
    fn the_api_key_is_write_only_and_private() {
        let mut h = harness("settings-key");
        let reply = set(
            &mut h,
            json!({"small_model.provider": "anthropic", "small_model.model": "m",
                   "small_model.api_key": "sk-test-SECRET"}),
        );
        assert_eq!(reply["ok"], true, "{reply}");
        assert!(!reply.to_string().contains("SECRET"), "{reply}");
        assert_eq!(reply["values"][API_KEY], "set");
        assert!(!reply.to_string().contains(KEY_FILE), "{reply}");
        let status = h.server.request(Request::Settings).to_string();
        assert!(!status.contains("SECRET"), "{status}");
        let key = h.server.config_file.with_file_name(KEY_FILE);
        assert_eq!(fs::read_to_string(&key).unwrap(), "sk-test-SECRET\n");
        assert_eq!(
            fs::metadata(&key).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let text = fs::read_to_string(&h.server.config_file).unwrap();
        assert!(!text.contains("SECRET"), "{text}");
        assert_eq!(
            h.server.cfg.small_model.api_key_file.as_deref(),
            Some(key.as_path())
        );
        assert_eq!(
            super::super::small_model::problem(&h.server.cfg.small_model),
            None
        );
        // Removing it removes the file and the key.
        let reply = set(&mut h, json!({API_KEY: ""}));
        assert_eq!(reply["values"][API_KEY], "none", "{reply}");
        assert!(!key.exists());
        assert_eq!(h.server.cfg.small_model.api_key_file, None);
    }

    #[test]
    fn a_new_endpoint_drops_the_stored_key_unless_one_comes_with_it() {
        let mut h = harness("settings-endpoint");
        let key = h.server.config_file.with_file_name(KEY_FILE);
        let first = json!({"small_model.provider": "anthropic", "small_model.model": "m",
                           "small_model.api_key": "sk-test-ONE"});
        assert_eq!(set(&mut h, first)["ok"], true);
        // Another model on the same endpoint keeps it.
        let reply = set(&mut h, json!({"small_model.model": "n"}));
        assert_eq!(reply["values"][API_KEY], "set", "{reply}");
        assert_eq!(reply.get("key_dropped"), None);
        // Another provider without a key drops it: it was given for Anthropic.
        let reply = set(&mut h, json!({"small_model.provider": "openai"}));
        assert_eq!(reply["key_dropped"], true, "{reply}");
        assert_eq!(reply["values"][API_KEY], "none", "{reply}");
        assert!(!key.exists());
        assert_eq!(h.server.cfg.small_model.api_key_file, None);
        // A new key in the same change is kept.
        set(&mut h, json!({"small_model.api_key": "sk-test-TWO"}));
        let reply = set(
            &mut h,
            json!({"small_model.provider": "compatible",
                   "small_model.base_url": "https://llm.example.com/v1",
                   "small_model.api_key": "sk-test-THREE"}),
        );
        assert_eq!(reply.get("key_dropped"), None, "{reply}");
        assert_eq!(fs::read_to_string(&key).unwrap(), "sk-test-THREE\n");
        // A new base URL alone drops it again.
        let reply = set(
            &mut h,
            json!({"small_model.base_url": "https://other.example.com/v1"}),
        );
        assert_eq!(reply["key_dropped"], true, "{reply}");
        assert!(!key.exists());
    }

    #[test]
    fn a_linked_config_stays_a_link_and_a_failed_save_keeps_the_old_key() {
        let mut h = harness("settings-link");
        let dir = h.server.config_file.parent().unwrap().to_path_buf();
        let dotfiles = dir.join("dotfiles");
        fs::create_dir_all(&dotfiles).unwrap();
        let real = dotfiles.join("config.toml");
        fs::write(&real, HAND_WRITTEN).unwrap();
        fs::remove_file(&h.server.config_file).unwrap();
        std::os::unix::fs::symlink(&real, &h.server.config_file).unwrap();
        let reply = set(
            &mut h,
            json!({"small_model.provider": "anthropic", "small_model.model": "m",
                   "small_model.api_key": "sk-test-OLD"}),
        );
        assert_eq!(reply["ok"], true, "{reply}");
        let meta = fs::symlink_metadata(&h.server.config_file).unwrap();
        assert!(meta.file_type().is_symlink(), "config.toml was replaced");
        let text = fs::read_to_string(&real).unwrap();
        assert!(
            text.contains("# my perch config") && text.contains("model = \"m\""),
            "{text}"
        );

        // The linked file's folder can't be written: the save fails, and the
        // key file and config.toml are both as they were.
        fs::set_permissions(&dotfiles, fs::Permissions::from_mode(0o500)).unwrap();
        if fs::write(dotfiles.join("probe"), "").is_ok() {
            fs::set_permissions(&dotfiles, fs::Permissions::from_mode(0o700)).unwrap();
            return; // root ignores the mode; nothing to show
        }
        let reply = set(&mut h, json!({"small_model.api_key": "sk-test-NEW"}));
        fs::set_permissions(&dotfiles, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(reply["ok"], false, "{reply}");
        let key = h.server.config_file.with_file_name(KEY_FILE);
        assert_eq!(fs::read_to_string(&key).unwrap(), "sk-test-OLD\n");
        assert_eq!(fs::read_to_string(&real).unwrap(), text);
        let left: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|n| n.ends_with(".new") || n.ends_with(".tmp"))
            .collect();
        assert!(left.is_empty(), "{left:?}");
    }

    #[test]
    fn a_bad_value_changes_nothing() {
        let mut h = harness("settings-bad");
        for bad in [
            json!({"small_model.base_url": "http://example.com/v1"}),
            json!({"small_model.base_url": "https://user:pw@example.com"}),
            json!({"small_model.provider": "evil"}),
            json!({"small_model.thread_titles": "yes"}),
            json!({"small_model.model": "a\nb"}),
            json!({"small_model.api_key": "two words"}),
            json!({"small_model.api_key_file": "/etc/shadow"}),
            json!({"server.listen": "0.0.0.0:1"}),
            json!({"server.allowed_origins": ["https://example.com"]}),
            json!({"dictation.command": ["sh", "-c", "id"]}),
            json!({"small_model.model": "fine", "small_model.provider": "nope"}),
            json!({}),
        ] {
            let reply = set(&mut h, bad.clone());
            assert_eq!(reply["ok"], false, "{bad} was taken: {reply}");
            assert_eq!(
                fs::read_to_string(&h.server.config_file).unwrap(),
                HAND_WRITTEN,
                "{bad} wrote the file"
            );
        }
        assert!(!h.server.config_file.with_file_name(KEY_FILE).exists());
        assert_eq!(h.server.cfg.small_model, Default::default());
    }

    #[test]
    fn numbers_lists_and_presets_are_checked_and_restart_keys_wait() {
        let mut h = harness("settings-kinds");
        let reply = set(
            &mut h,
            json!({
                "agents.max_agents": 5,
                "agents.fallback": ["codex", "codex"],
                "agents.preset": "claude-agent",
                "rings.agents": ["claude", "aider"],
                "worktrees.env_keys": ["DATABASE_URL"],
                "watchers.gh": "/usr/bin/gh",
                "server.max_upload_mb": 50,
                "agents.enabled": false,
            }),
        );
        assert_eq!(reply["ok"], true, "{reply}");
        // Live keys apply at once; start-up keys wait and say so.
        assert_eq!(h.server.cfg.agents.max_agents, 5);
        assert_eq!(h.server.cfg.agents.fallback, ["codex"]);
        assert_eq!(h.server.cfg.watchers.gh, "/usr/bin/gh");
        assert_eq!(h.server.cfg.server.max_upload_mb, 25);
        assert!(h.server.cfg.agents.enabled);
        let restart = reply["restart"].as_array().unwrap();
        assert!(restart.contains(&json!("server.max_upload_mb")), "{reply}");
        assert!(restart.contains(&json!("agents.enabled")), "{reply}");
        assert!(!restart.contains(&json!("agents.max_agents")), "{reply}");
        assert!(
            !restart.contains(&json!("server.exit_when_empty")),
            "{reply}"
        );
        let agents = reply["agent_presets"].as_array().unwrap();
        assert!(
            agents.contains(&json!("claude-agent")) && !agents.contains(&json!("shell")),
            "{reply}"
        );
        assert_eq!(h.server.cfg.agents.preset, "claude-agent");
        let text = fs::read_to_string(&h.server.config_file).unwrap();
        assert!(
            text.contains("# my perch config") && text.contains("max_agents = 5"),
            "{text}"
        );

        let before = fs::read_to_string(&h.server.config_file).unwrap();
        for bad in [
            json!({"agents.max_agents": 0}),
            json!({"agents.max_agents": 101}),
            json!({"agents.max_agents": -1}),
            json!({"agents.max_agents": 2.5}),
            json!({"agents.handoff_at": 101}),
            json!({"agents.fallback": ["evil"]}),
            json!({"agents.fallback": "codex"}),
            json!({"agents.preset": "shell"}),
            json!({"default_preset": "missing"}),
            json!({"rings.agents": ["sh -c id"]}),
            json!({"worktrees.env_keys": ["1BAD"]}),
            json!({"worktrees.env_keys": ["A=B"]}),
            json!({"worktrees.env_keys": ["PATH"]}),
            json!({"worktrees.env_keys": ["DATABASE_URL", "LD_PRELOAD"]}),
            json!({"worktrees.dir": "../../etc"}),
            json!({"watchers.gh": "gh; rm -rf ~"}),
            json!({"watchers.gh": "relative/gh"}),
            json!({"notify.command": "echo a\necho b"}),
            json!({"dictation.max_seconds": 601}),
        ] {
            let reply = set(&mut h, bad.clone());
            assert_eq!(reply["ok"], false, "{bad} was taken: {reply}");
            assert_eq!(
                fs::read_to_string(&h.server.config_file).unwrap(),
                before,
                "{bad}"
            );
        }
        // Back to the value it started with: nothing waits any more.
        let reply = set(&mut h, json!({"server.max_upload_mb": null}));
        let restart = reply["restart"].as_array().unwrap();
        assert!(!restart.contains(&json!("server.max_upload_mb")), "{reply}");
    }

    #[test]
    fn every_key_takes_its_range_and_refuses_outside_it() {
        let mut h = harness("settings-every-key");
        for spec in SPECS {
            let key = spec.key;
            match spec.kind {
                Kind::Int(min, max) => {
                    for ok in [min, max] {
                        let reply = set(&mut h, json!({ key: ok }));
                        assert_eq!(reply["ok"], true, "{key}={ok}: {reply}");
                        assert_eq!(reply["values"][key], ok, "{key}");
                    }
                    let before = fs::read_to_string(&h.server.config_file).unwrap();
                    for bad in [
                        json!(max + 1),
                        json!("5"),
                        json!(-1),
                        json!(1.5),
                        json!(true),
                    ] {
                        let reply = set(&mut h, json!({ key: bad.clone() }));
                        assert_eq!(reply["ok"], false, "{key}={bad} was taken");
                    }
                    if min > 0 {
                        let reply = set(&mut h, json!({ key: min - 1 }));
                        assert_eq!(reply["ok"], false, "{key} below {min} was taken");
                    }
                    assert_eq!(fs::read_to_string(&h.server.config_file).unwrap(), before);
                }
                Kind::Bool => {
                    for on in [true, false] {
                        let reply = set(&mut h, json!({ key: on }));
                        assert_eq!(reply["ok"], true, "{key}: {reply}");
                        assert_eq!(reply["values"][key], on, "{key}");
                    }
                    for bad in [json!("yes"), json!(1), json!(["a"])] {
                        assert_eq!(
                            set(&mut h, json!({ key: bad.clone() }))["ok"],
                            false,
                            "{key}={bad}"
                        );
                    }
                }
                Kind::Choice(options) => {
                    for ok in options {
                        assert_eq!(set(&mut h, json!({ key: ok }))["ok"], true, "{key}={ok}");
                    }
                    assert_eq!(set(&mut h, json!({ key: "nope" }))["ok"], false, "{key}");
                    assert_eq!(set(&mut h, json!({ key: 3 }))["ok"], false, "{key}");
                }
                Kind::Text(_) | Kind::List(..) | Kind::Preset(_) => {
                    for bad in [json!(5), json!(true), json!({"a": 1})] {
                        assert_eq!(
                            set(&mut h, json!({ key: bad.clone() }))["ok"],
                            false,
                            "{key}={bad}"
                        );
                    }
                    if let Kind::List(_, most) = spec.kind {
                        let many: Vec<String> = (0..=most).map(|i| format!("a{i}")).collect();
                        assert_eq!(
                            set(&mut h, json!({ key: many }))["ok"],
                            false,
                            "{key} too long"
                        );
                    }
                    if let Kind::Text(_) = spec.kind {
                        let long = "a".repeat(MAX_TEXT + 1);
                        assert_eq!(set(&mut h, json!({ key: long }))["ok"], false, "{key} long");
                        assert_eq!(
                            set(&mut h, json!({ key: "a\tb" }))["ok"],
                            false,
                            "{key} control"
                        );
                    }
                }
            }
            assert_eq!(set(&mut h, json!({ key: null }))["ok"], true, "{key} null");
        }
    }

    #[test]
    fn keys_read_once_at_start_match_the_apps_restart_list() {
        let mut waits: Vec<&str> = SPECS.iter().filter(|s| !s.live).map(|s| s.key).collect();
        waits.sort_unstable();
        let ts = fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/web/src/daemon-settings.ts"
        ))
        .unwrap();
        let list = ts
            .split("RESTART_KEYS")
            .nth(1)
            .unwrap()
            .split("];")
            .next()
            .unwrap();
        let mut app: Vec<&str> = list.split('"').skip(1).step_by(2).collect();
        app.sort_unstable();
        assert_eq!(waits, app);
    }

    #[test]
    fn a_tui_change_from_a_stale_copy_does_not_undo_the_app() {
        let mut h = harness("settings-stale-tui");
        let stale = h.server.cfg.clone();
        assert_eq!(set(&mut h, json!({"agents.max_agents": 5}))["ok"], true);
        let mut from_tui = stale;
        from_tui.rings.on_idle = !from_tui.rings.on_idle;
        let on_idle = from_tui.rings.on_idle;
        h.server
            .config_set_keys(0, from_tui, Some(vec!["rings.on_idle".into()]));
        assert_eq!(
            h.server.cfg.agents.max_agents, 5,
            "the app's change was undone"
        );
        assert_eq!(h.server.cfg.rings.on_idle, on_idle);
        // A key a client may not set live is not taken.
        let mut sneaky = h.server.cfg.clone();
        sneaky.server.max_upload_mb = 9999;
        h.server
            .config_set_keys(0, sneaky, Some(vec!["server.max_upload_mb".into()]));
        assert_eq!(h.server.cfg.server.max_upload_mb, 25);
    }

    #[test]
    fn a_broken_config_is_not_overwritten() {
        let mut h = harness("settings-broken");
        fs::write(&h.server.config_file, "[agents\n").unwrap();
        let reply = set(&mut h, json!({"small_model.model": "m"}));
        assert_eq!(reply["ok"], false, "{reply}");
        assert_eq!(
            fs::read_to_string(&h.server.config_file).unwrap(),
            "[agents\n"
        );
        assert_eq!(h.server.request(Request::Settings)["ok"], false);
    }

    #[test]
    fn trust_all_folders_is_a_live_setting_off_by_default() {
        let mut h = harness("settings-trust-all");
        let shown = h.server.request(Request::Settings);
        assert_eq!(
            shown["values"]["agents.trust_all_folders"], false,
            "{shown}"
        );
        let reply = set(&mut h, json!({"agents.trust_all_folders": true}));
        assert_eq!(reply["ok"], true, "{reply}");
        assert!(h.server.cfg.agents.trust_all_folders);
        assert_eq!(
            set(&mut h, json!({"agents.trust_all_folders": "yes"}))["ok"],
            false
        );
    }

    #[test]
    fn settings_are_refused_inside_a_pane_and_for_view_devices() {
        for req in [
            Request::Settings,
            Request::SettingsSet {
                values: [("small_model.model".to_string(), json!("m"))].into(),
            },
            Request::SettingsSet {
                values: [("agents.trust_all_folders".to_string(), json!(true))].into(),
            },
        ] {
            assert!(req.refused_in_pane(), "{req:?}");
            let message = ClientMsg::Request { id: 1, req };
            assert!(Scope::View.check(access(&message)).is_err());
            assert!(Scope::Full.check(access(&message)).is_ok());
        }
    }
}
