# Getting started

[Back to the README](../README.md)

perch runs your coding agents (like Claude Code or Codex) in the background. You steer them from a desktop app, a browser, your phone or a terminal. If you close the app, the agents keep working.

<p align="center"><img src="assets/how-it-works.svg" width="720" alt="The desktop app, a browser, a phone and a terminal all attach to perch, which runs in the background and owns the agents such as Claude Code and Codex"></p>

## 1. Pick a setup

- **Just my computer.** The desktop app on Linux, or on Windows connected to a server. Pick this to try perch.
- **A server I reach from anywhere.** perch runs on a VPS or home server, and you connect from any device. Pick this for agents that keep working when your laptop is closed.
- **Phone.** Nothing to install. You open perch from your server and add it to your home screen.

The steps for each are in [Install and first run](install.md).

## 2. Install

On Linux, one command (until version 0.3.0 is released, it needs the version):

```sh
curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | PERCH_VERSION=v0.3.0-rc.9 sh
```

Choose the desktop app when it asks, then open **perch** from your app launcher.

## 3. Sign in to an agent

Open **Settings, Providers**. Sign in to Claude Code or Codex there. perch uses the agent's own sign-in and never sees your password or token. See [Providers](providers.md).

## 4. Start a thread

A thread is one conversation with one agent in one folder. Press **New thread**, pick a folder, describe the task and send. You see the plan, the tool calls and the changes as they happen.

## 5. Answer when it rings

When an agent needs a yes or an answer, perch rings. The thread shows on **Home** and sends a notification. Approve, deny or answer from there. See [Threads and approvals](threads.md).

## 6. Add your phone

On the server, run `perch pair --label phone` and open the link on your phone. See [Phone](install.md#phone).

## Next

- Ask the [Home assistant](home.md) what is running.
- Let agents start on their own with [schedules and watchers](agents.md#schedules).
- Work in a terminal: [CLI and terminal client](cli.md).
