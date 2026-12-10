//! The built-in prompt a Claude agent gets when no profile sets its persona:
//! what perch is, so "the app" means perch and not a codebase to search for,
//! and how to talk to the person.

use super::agent::AgentSpec;

const PROMPT: &str = include_str!("default_prompt.md");

/// Flags that set or add to Claude's system prompt. A preset that brings its
/// own keeps it and gets nothing from perch.
const PROMPT_FLAGS: &[&str] = &[
    "--system-prompt",
    "--system-prompt-file",
    "--append-system-prompt",
    "--append-system-prompt-file",
];

/// The arguments that add perch's prompt to a Claude agent without a profile,
/// or none when the agent is another provider or its preset sets a prompt.
pub(super) fn args(spec: &AgentSpec) -> Vec<String> {
    if spec.provider != "claude" || spec.program.iter().skip(1).any(|a| sets_prompt(a)) {
        return Vec::new();
    }
    vec!["--append-system-prompt".into(), PROMPT.trim_end().into()]
}

fn sets_prompt(arg: &str) -> bool {
    let flag = arg.split_once('=').map_or(arg, |(flag, _)| flag);
    PROMPT_FLAGS.iter().any(|f| f.eq_ignore_ascii_case(flag))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(provider: &str, program: &[&str]) -> AgentSpec {
        AgentSpec {
            provider: provider.into(),
            program: program.iter().map(|s| s.to_string()).collect(),
            cwd: None,
            env: Vec::new(),
            model: None,
            effort: None,
            permission_mode: "default".into(),
            chosen_mode: false,
            project_settings: false,
            chat_folder: true,
        }
    }

    #[test]
    fn a_plain_claude_agent_learns_it_runs_in_perch() {
        let args = args(&spec("claude", &["claude"]));
        assert_eq!(args[0], "--append-system-prompt");
        assert!(args[1].contains("running inside perch"));
        assert!(args[1].contains("answer from that list"));
    }

    #[test]
    fn a_preset_with_its_own_prompt_keeps_it() {
        for arg in [
            "--append-system-prompt",
            "--append-system-prompt=be terse",
            "--system-prompt-file=/x",
            "--SYSTEM-PROMPT",
        ] {
            assert!(args(&spec("claude", &["claude", arg])).is_empty(), "{arg}");
        }
    }

    #[test]
    fn other_providers_get_nothing() {
        assert!(args(&spec("codex", &["codex"])).is_empty());
        assert!(args(&spec("acp", &["opencode", "acp"])).is_empty());
    }
}
