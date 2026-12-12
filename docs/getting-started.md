# Getting started

[Back to the README](../README.md)

perch is a daemon that owns your coding agents, plus clients that attach to it: a desktop app, a browser and phone client, and a terminal client. Close a client and the agents keep working.

1. **Install.** Run the installer and choose the desktop app, or the CLI and terminal client. See [Install](install.md).
2. **Sign in to an agent.** Install and sign in to Claude Code or Codex as you normally would. perch drives those CLIs and never sees your token. The first-run setup and Settings, Providers show which ones it found: see [Providers](providers.md).
3. **Start a thread.** Pick a folder, write what you want done and send it. The thread shows the agent's plan, tool calls, diff and cost.
4. **Answer when it rings.** A permission prompt or a question marks the thread as needing you, lists it in the inbox and sends a notification. See [Threads and approvals](threads.md).
5. **Add your phone.** Run `perch pair --label phone` and open the link or scan the QR code. See [Phone and remote](remote.md).
6. **Let it work without you.** Add a schedule or a watcher: see [Automations](agents.md#schedules).

Where to go next:

- Ask the [Home assistant](home.md) what is running, or call it.
- Learn the [terminal client keys](terminal.md) if you work over ssh.
- Look up a command in the [CLI reference](cli.md), or a key in [Settings](settings.md).
