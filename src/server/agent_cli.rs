//! Explain missing agent executables using the daemon's identity and the
//! environment used to look up that command.

use std::ffi::{CStr, OsStr, OsString};
use std::mem::MaybeUninit;
use std::path::Path;
use std::ptr;

use crate::config::Preset;

fn account() -> String {
    // SAFETY: geteuid has no preconditions. getpwuid_r writes into the supplied
    // storage and points into it on success; copy the name before it drops.
    unsafe {
        let uid = libc::geteuid();
        let mut entry = MaybeUninit::<libc::passwd>::uninit();
        let mut buffer = [0; 16 * 1024];
        let mut result = ptr::null_mut();
        if libc::getpwuid_r(
            uid,
            entry.as_mut_ptr(),
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut result,
        ) == 0
            && !result.is_null()
        {
            return format!("{:?} (uid {uid})", CStr::from_ptr((*result).pw_name));
        }
        format!("uid {uid}")
    }
}

fn describe(value: Option<&OsStr>) -> String {
    match value {
        Some(value) => format!("{value:?}"),
        None => "(unset)".into(),
    }
}

fn missing_config(
    provider: &str,
    home: Option<&Path>,
    env: impl FnOnce(&str) -> Option<OsString>,
) -> Option<String> {
    let (default, var) = match provider {
        "claude" => (".claude", "CLAUDE_CONFIG_DIR"),
        "codex" => (".codex", "CODEX_HOME"),
        _ => return None,
    };
    let (dir, label) = match env(var) {
        Some(dir) => (Path::new(&dir).to_path_buf(), var.to_owned()),
        None => (home?.join(default), format!("$HOME/{default}")),
    };
    // Relative overrides depend on the CLI's working directory. Avoid
    // checking them against the daemon's working directory.
    (dir.is_absolute() && matches!(dir.try_exists(), Ok(false))).then_some(label)
}

fn message(
    user: &str,
    home: Option<&OsStr>,
    path: Option<&OsStr>,
    missing_dir: Option<&str>,
) -> String {
    let mut text = format!(
        "perch runs as {user}. This command uses HOME={} and PATH={}.",
        describe(home),
        describe(path)
    );
    if let Some(dir) = missing_dir {
        text.push_str(&format!(
            " The agent config directory ({dir}) is missing. A CLI installed and signed in under another user may be unavailable to perch."
        ));
    }
    text.push_str(
        " Install and sign in to the CLI as this user, set an absolute command path in the preset, or run perch as the user who already has the CLI.",
    );
    text
}

pub(super) fn help<'a>(provider: &str, override_env: impl Fn(&str) -> Option<&'a OsStr>) -> String {
    let daemon_home = std::env::var_os("HOME");
    let daemon_path = std::env::var_os("PATH");
    let home = override_env("HOME").or(daemon_home.as_deref());
    let path = override_env("PATH").or(daemon_path.as_deref());
    let fallback_home = home.is_none().then(dirs::home_dir).flatten();
    let missing_dir = missing_config(
        provider,
        home.map(Path::new).or(fallback_home.as_deref()),
        |key| {
            override_env(key)
                .map(OsStr::to_os_string)
                .or_else(|| std::env::var_os(key))
        },
    );
    message(&account(), home, path, missing_dir.as_deref())
}

/// The documented way to install a provider's CLI, for a card to show with a
/// copy button. perch does not run it: installers differ by platform and
/// touch the user's shell setup. None for a provider without one.
pub(super) fn install_command(provider: &str) -> Option<&'static str> {
    match provider {
        "claude" => Some("curl -fsSL https://claude.ai/install.sh | bash"),
        "codex" => Some("npm install -g @openai/codex"),
        _ => None,
    }
}

pub(super) fn missing_preset(preset: &Preset) -> String {
    let Some(program) = preset.command.first() else {
        return "Set an absolute CLI path in this preset's command.".into();
    };
    let provider = preset.agent.as_deref().unwrap_or_default();
    let hint = help(provider, |key| preset.env.get(key).map(OsStr::new));
    format!("{program:?} not found or not executable. {hint}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_claude_and_codex_have_an_install_command() {
        assert!(
            install_command("claude")
                .unwrap()
                .contains("claude.ai/install")
        );
        assert!(install_command("codex").unwrap().contains("@openai/codex"));
        assert_eq!(install_command("acp"), None);
    }

    #[test]
    fn explains_the_account_lookup_and_remedies() {
        let text = message(
            "\"perch\" (uid 1000)",
            Some(OsStr::new("/var/lib/perch")),
            Some(OsStr::new("/usr/bin:/bin")),
            Some("$HOME/.codex"),
        );
        for part in [
            "perch runs as \"perch\" (uid 1000)",
            "HOME=\"/var/lib/perch\"",
            "PATH=\"/usr/bin:/bin\"",
            "$HOME/.codex) is missing",
            "sign in to the CLI as this user",
            "absolute command path in the preset",
            "run perch as the user who already has the CLI",
        ] {
            assert!(text.contains(part), "{text}");
        }
    }

    #[test]
    fn config_hint_checks_the_provider_directory_and_honors_overrides() {
        let home = tempfile::tempdir().unwrap();
        for (provider, dir) in [("claude", ".claude"), ("codex", ".codex")] {
            assert_eq!(
                missing_config(provider, Some(home.path()), |_| None),
                Some(format!("$HOME/{dir}"))
            );
            std::fs::create_dir(home.path().join(dir)).unwrap();
            assert_eq!(missing_config(provider, Some(home.path()), |_| None), None);
        }
        let custom = home.path().join("codex-other");
        assert_eq!(
            missing_config("codex", Some(home.path()), |key| {
                assert_eq!(key, "CODEX_HOME");
                Some(custom.into_os_string())
            }),
            Some("CODEX_HOME".into())
        );
        assert_eq!(missing_config("acp", Some(home.path()), |_| None), None);
    }

    #[test]
    fn daemon_launch_reports_the_lookup_for_structured_and_terminal_presets() {
        use super::super::agent_panes::tests::Harness;

        let mut h = Harness::new("agent-cli-missing");
        let path = h.dir.to_str().unwrap();
        for (name, agent) in [
            ("codex-agent", Some("codex")),
            ("codex-terminal", None),
            ("opencode-agent", Some("acp")),
        ] {
            let program = if agent == Some("acp") {
                "opencode"
            } else {
                "codex"
            };
            h.server.cfg.presets.retain(|preset| preset.name != name);
            h.server.cfg.presets.push(Preset {
                name: name.into(),
                command: vec![program.into()],
                agent: agent.map(str::to_owned),
                env: [("PATH".into(), path.into())].into(),
                ..Preset::default()
            });

            let error = h
                .server
                .spawn(name, Some(h.dir.clone()), 24, 80)
                .unwrap_err();
            assert!(error.contains("perch runs as"), "{error}");
            assert!(error.contains(&format!("PATH={path:?}")), "{error}");
        }
    }

    #[test]
    fn shows_an_unset_path_and_escapes_control_characters() {
        let text = message("uid 1000", Some(OsStr::new("/home/test\n")), None, None);
        assert!(text.contains("HOME=\"/home/test\\n\" and PATH=(unset)"));
        assert!(!text.contains("config directory"));
        assert!(!text.contains('\n'));
    }
}
