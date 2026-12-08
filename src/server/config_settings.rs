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
    Choice(&'static [&'static str]),
    /// One line; "" clears it, so the default applies.
    Text(fn(&str) -> Result<(), String>),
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
}

impl Server {
    /// `settings` (#173): every key a client may set, with its value on
    /// disk and whether it waits for a restart. No secret values.
    pub(super) fn settings_status(&self) -> Value {
        let disk = match self.read_config_file() {
            Ok(cfg) => cfg,
            Err(error) => return json!({"ok": false, "error": format!("{error:#}")}),
        };
        let running = values(&self.cfg);
        let mut shown = values(&disk);
        let restart: Vec<&str> = SPECS
            .iter()
            .filter(|s| !s.live && shown.get(s.key) != running.get(s.key))
            .map(|s| s.key)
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
        json!({
            "ok": true,
            "values": shown,
            "restart": restart,
            "presets": presets,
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
            let value = check(spec, value)?;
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
            if SPECS.iter().any(|s| s.key == *key && s.live) {
                copy(key, &saved, &mut self.cfg);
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

/// The checked value of one change, or why it is refused.
fn check(spec: &Spec, value: Value) -> Result<Value> {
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
    fn settings_are_refused_inside_a_pane_and_for_view_devices() {
        for req in [
            Request::Settings,
            Request::SettingsSet {
                values: [("small_model.model".to_string(), json!("m"))].into(),
            },
        ] {
            assert!(req.refused_in_pane(), "{req:?}");
            let message = ClientMsg::Request { id: 1, req };
            assert!(Scope::View.check(access(&message)).is_err());
            assert!(Scope::Full.check(access(&message)).is_ok());
        }
    }
}
