<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-on-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-on-light.svg">
    <img src="assets/perch.svg" width="112" alt="perch logo">
  </picture>
</p>

<h1 align="center">perch</h1>

<p align="center">Run coding agents on your own server and steer them from your desktop, phone or terminal.</p>

<p align="center">
  <a href="https://github.com/elyesghazel/perch/releases/latest"><strong>Download</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="https://perch.elyesghazel.ch/docs/">Docs</a> ·
  <a href="docs/README.md">Docs in the repo</a>
</p>

<p align="center">
  <img src="assets/perch-demo.gif" width="880" alt="A task goes to an agent, perch rings when it needs approval, the change is approved from a phone, committed and opened as a pull request, a reviewer agent replies, a watcher starts a test run">
</p>

A daemon on your machine or server owns the agents. Start a thread at your desk, close the laptop, and pick it up later from any device. perch rings when an agent needs you.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | sh
```

In a terminal the installer asks what to set up: the **desktop app** (with the CLI), the CLI and terminal client, or a **server** with a systemd user service. Pass `--desktop`, `--cli` or `--server` to skip the question. Run it again to update. More in [Install](docs/install.md).

## What you get

- **Threads.** Claude Code, Codex and ACP agents run side by side, each with its plan, tool calls, diff and cost. Review, commit and open the pull request in the same place.
- **Home.** An assistant thread that briefs you on everything that is running, answers "what is stuck?" and can be called by voice.
- **Rings.** A permission prompt or a question lands in the inbox and on your phone. Approve, deny or answer from wherever you are.
- **Automations.** Schedules and watchers start agents from a cron expression, a GitHub issue, a failed CI run, a mail, a webhook or a file change.
- **Phone and remote.** The web client works as a phone app. The desktop app, browser and terminal all attach to the same daemon.
- **Providers.** Sign in to your own agent CLIs. When one hits its usage limit, a thread can continue on another.

## Docs

The full help is at [perch.elyesghazel.ch/docs](https://perch.elyesghazel.ch/docs/) and in [docs/](docs/README.md):

| | |
|---|---|
| [Getting started](docs/getting-started.md) | the first ten minutes |
| [Install](docs/install.md) | installer, Docker, building from source |
| [Home and calls](docs/home.md) | the Home assistant and voice calls |
| [Threads and approvals](docs/threads.md) | rings, review, commit and pull request |
| [Automations](docs/agents.md) | sub-agents, schedules, profiles, watchers |
| [Phone and remote](docs/remote.md) | pairing, `tailscale serve`, web client, connector |
| [Providers and accounts](docs/providers.md) | supported agents, sign-in, local models |
| [Settings](docs/settings.md) | config file, dictation, speech |
| [CLI and terminal client](docs/cli.md) | command reference and [keys](docs/terminal.md) |
| [Security](docs/security.md) | the security model |
| [Troubleshooting](docs/troubleshooting.md) | common problems |

## License

MIT
