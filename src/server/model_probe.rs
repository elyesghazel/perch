//! Codex's models before any Codex agent has run (#248).
//!
//! Claude's picker has a table of names to start with; Codex has none, so its
//! models only appeared once a Codex agent had started and reported them. The
//! daemon now asks an installed Codex for its `model/list` itself (a
//! short-lived `app-server` that opens no thread, see `usage_probe.rs`) when a
//! client asks for the presets, and keeps the answer like an agent's own
//! report.

use std::time::{Duration, Instant};

use super::state::Server;
use super::{ServerEvent, setup, usage_probe};
use crate::models::ModelInfo;

/// A failed read is not repeated before this.
const RETRY: Duration = Duration::from_secs(60);
const PROBE_ENV: &[&str] = &["PATH", "HOME", "CODEX_HOME"];

/// Whether a preset whose last read began at `last` (and may still run) is
/// due for one now.
pub(super) fn due(last: Option<(Instant, bool)>, now: Instant) -> bool {
    match last {
        None => true,
        Some((_, true)) => false,
        Some((at, false)) => now.duration_since(at) >= RETRY,
    }
}

impl Server {
    /// Start a model read for every enabled, installed Codex preset that has
    /// no list yet. The answer comes back as `ServerEvent::ModelsProbe`.
    pub(super) fn models_probe(&mut self) {
        let now = Instant::now();
        let wanted: Vec<_> = self
            .cfg
            .presets
            .iter()
            .filter(|p| {
                !p.disabled
                    && p.agent.as_deref() == Some("codex")
                    && !self.model_reports.contains_key(&p.name)
                    && due(self.model_probes.get(&p.name).copied(), now)
            })
            .filter_map(|p| {
                let program = setup::program(p)?;
                let env: Vec<(String, String)> = p
                    .env
                    .iter()
                    .filter(|(key, _)| PROBE_ENV.contains(&key.as_str()))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                Some((p.name.clone(), program.to_string_lossy().into_owned(), env))
            })
            .collect();
        for (name, program, env) in wanted {
            let events = self.events.clone();
            let answer_to = name.clone();
            let spawned = std::thread::Builder::new()
                .name("model-probe".into())
                .spawn(move || {
                    let result = std::panic::catch_unwind(|| {
                        usage_probe::codex_models(&program, &env, usage_probe::TIMEOUT)
                    })
                    .unwrap_or_else(|_| Err("the read stopped unexpectedly".into()));
                    let _ = events.send(ServerEvent::ModelsProbe(answer_to, result));
                });
            if spawned.is_ok() {
                self.model_probes.insert(name, (now, true));
            }
        }
    }

    /// A model read finished: keep its list like an agent's own report.
    pub(super) fn models_probed(&mut self, preset: &str, result: Result<Vec<ModelInfo>, String>) {
        self.model_probes
            .insert(preset.to_owned(), (Instant::now(), false));
        let Ok(models) = result else { return };
        if self.model_reports.contains_key(preset) {
            return;
        }
        if let (Some(store), Ok(body)) = (self.store.as_mut(), serde_json::to_string(&models)) {
            store.save_model_report(preset, &body);
        }
        self.model_reports.insert(preset.to_owned(), models);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_read_is_due_once_and_again_after_a_failure_only_later() {
        let now = Instant::now();
        assert!(due(None, now));
        assert!(!due(Some((now, true)), now + Duration::from_secs(600)));
        assert!(!due(Some((now, false)), now + Duration::from_secs(5)));
        assert!(due(Some((now, false)), now + RETRY));
    }
}
