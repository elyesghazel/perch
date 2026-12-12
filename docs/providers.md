# Providers and accounts

[Back to the README](../README.md)

## Supported agents

| Agent | How perch runs it |
|---|---|
| Claude Code | `claude` with stream-json: approvals, plans, meters, sub-agents, profiles |
| Codex | `codex app-server`: approvals, plans, fork and edit from a reply |
| ACP agents | Any agent that speaks ACP over stdio as an `agent = "acp"` preset. OpenCode (`opencode acp`) is the built-in one; others such as Gemini CLI or Goose take a preset with their ACP command |
| Local models | Setup finds Ollama and LM Studio and can install a pinned OpenCode that uses them, or an OpenAI-compatible URL |
| Anything else | Any terminal program in a pane, with rings from bells, notifications or `perch notify` |

## Sign in and the Providers tab

Settings, Providers shows Claude and Codex as cards: installed, signed in,
version and one main action. Sign in runs the CLI's own sign-in on the daemon
(`codex login --device-auth`, `claude auth login`) and shows its page and code
in a dialog, so no terminal is needed; the token stays with the CLI. perch does
not run installers: Install shows the documented command with a copy button.
The default agent for new tasks is `default_preset` in config.toml. Codex's
models are read from `codex app-server` (`model/list`) when the web client asks
for the presets, so they are in the model picker before any Codex agent runs.


Usage limits, fallback to another provider and the Usage pill are described under [guardrails](agents.md#agents-that-run-agents). To run the agent CLIs in Docker, see [adding agent CLIs to the container](server.md#adding-agent-clis-to-the-container).
