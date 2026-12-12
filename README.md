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
  <a href="https://github.com/elyesghazel/perch/actions/workflows/ci.yml"><img src="https://github.com/elyesghazel/perch/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/elyesghazel/perch/releases/latest"><img src="https://img.shields.io/github/v/release/elyesghazel/perch" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/elyesghazel/perch" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#supported-agents">Agents</a> ·
  <a href="#docs">Docs</a>
</p>

<p align="center">
  <img src="assets/perch-demo.gif" width="880" alt="A task goes to an agent, perch rings when it needs approval, the change is approved from a phone, committed and opened as a pull request, a reviewer agent replies, a watcher starts a test run">
</p>

```sh
curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | sh
```

## Why perch

**Agents keep working when you close the laptop.** A daemon on your server owns the agents. Give one a task, close the lid, and pick it up later from any device. Claude Code, Codex and open source agents run side by side, each with its plan, tool calls, diff and cost.

**perch rings when an agent needs you.** A permission prompt or a question lights up the agent, lands in the inbox, and reaches your phone as a notification. Approve, deny or answer from wherever you are.

<p align="center">
  <img src="assets/readme/rings.jpg" width="640" alt="An agent waits for approval to run npm test, its row in the sidebar is marked as needing you">
  <img src="assets/readme/phone-inbox.jpg" width="196" alt="The same approval in the phone inbox, next to an agent parked at its usage limit">
</p>

**Review, commit and open the pull request in the same place.** The diff panel shows what an agent changed in its worktree. Stage, commit with the repository's hooks, push and open a PR through `gh`.

<p align="center"><img src="assets/readme/ship.jpg" width="840" alt="The diff panel after a commit and push, with the opened pull request link"></p>

**Agents work together.** An agent can start sub-agents and wait for them. Mention a profile such as `@reviewer` in a thread and it answers there; agents can bring each other back in for a few turns.

<p align="center"><img src="assets/readme/rooms.jpg" width="840" alt="A thread where a reviewer profile checks the last commit, asks for a change and approves it"></p>

**Work starts without you.** Schedules run an agent on a cron expression. Watchers start one from a GitHub issue, a CI failure, a mail, a webhook or a file change, and by default ask in the inbox first. When a provider hits its usage limit, the thread continues on another provider or resumes when the limit resets.

<p align="center">
  <img src="assets/readme/watchers.jpg" width="420" alt="A nightly test schedule with its run history">
  <img src="assets/readme/handoff.jpg" width="420" alt="A Claude thread at its usage limit continued on Codex">
</p>

**Every client sees the same agents.** The browser and phone client (a PWA), the desktop app and the terminal client all attach to the same daemon. The terminal client works over ssh like tmux.

<p align="center"><img src="assets/readme/tui.jpg" width="840" alt="The terminal client with the sidebar, a thread and a reviewer pane"></p>

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | sh
perch                         # start the daemon and attach in this terminal
```

`get.sh` installs to `~/.local/bin` on Linux. In a terminal, choose the desktop app,
CLI and TUI, or a server with a systemd user service and a loopback listener.
For unattended installs, pass `--desktop`, `--cli`, or `--server` to `sh -s --`.
Without a terminal, or with `--yes` or `PERCH_YES=1`, the default installs the
CLI and desktop app when available. Ready-built releases cover x86_64 and
aarch64. The installer uses cargo when no ready-built CLI is available.
Run it again to update, or use `… | sh -s -- --uninstall` to remove the
installed files and keep your config. To install with cargo, run
`cargo install --git https://github.com/elyesghazel/perch`.

Install and run perch as your own user, using the systemd user service for a
background daemon. Install and sign in to your agent CLIs under that same
account. A separate system user has its own home directory and may have a
different PATH. Docker uses a dedicated account inside the container.

For the browser, phone and desktop app, give the daemon a listen address in `~/.config/perch/config.toml`, run it, and pair a device:

```toml
[server]
listen = "127.0.0.1:7878"
exit_when_empty = false
```

```sh
perch serve                   # or the systemd user service in contrib/systemd/
perch pair --label phone      # single-use link and QR code, valid for 5 minutes
```

The daemon listens on loopback only and never speaks TLS itself. To reach it from your phone, put `tailscale serve` (or another TLS proxy) in front: see [docs/server.md](docs/server.md).

### Docker

The image runs the daemon (`perch serve`) as a non-root user (uid 1000). Publish the port on the host's loopback only:

```sh
docker run -d --name perch \
  -p 127.0.0.1:7878:7878 \
  -v perch-config:/config -v perch-state:/state -v perch-home:/home/perch \
  -v "$HOME/work:/workspace" \
  ghcr.io/elyesghazel/perch:edge
docker exec perch perch pair --label laptop   # prints a link: open it on the host
```

`:edge` follows `main`. `:latest` and the version tags are published from the first stable release after this image was added.

Open exactly `http://localhost:7878`: that is the URL the image's default config names (`public_url`), and the daemon accepts no other host name.

Or with Compose:

```yaml
services:
  perch:
    image: ghcr.io/elyesghazel/perch:edge
    restart: unless-stopped
    ports:
      - "127.0.0.1:7878:7878"
    volumes:
      - perch-config:/config   # config.toml
      - perch-state:/state     # paired devices, agent history, trusted folders
      - perch-home:/home/perch # agent CLI sign-ins and settings
      - ./work:/workspace      # the folders agents work in
volumes:
  perch-config:
  perch-state:
  perch-home:
```

- Pairing stays on and nothing in the image turns it off. The port speaks plain HTTP, so keep `127.0.0.1:` in front of the port mapping and reach the daemon from other devices through a reverse proxy or Tailscale: see [docs/server.md](docs/server.md).
- Other containers on the same Docker network can reach the port, so pairing is what protects it. The daemon only listens on `0.0.0.0` because the image's entrypoint starts it with `PERCH_ALLOW_NON_LOOPBACK_LISTEN=1`. Panes and derived images do not inherit it, so an image or `command:` that runs `perch serve` itself has to set it. Without it that listen address is still refused, and the opt-in never applies to the connector listener.
- Install and sign in to the agent CLIs **inside the container** as its `perch` user. The base image includes a shell, git and a pty. See [adding agent CLIs to the container](docs/server.md#adding-agent-clis-to-the-container) for a derived image and sign-in commands.
- Sign-ins (`claude`, `codex`) live in `/home/perch`: keep the `perch-home` volume, or every upgrade loses them. The volume is filled from the image only when it is new, so in your own image install the CLIs outside `/home/perch` (for example in `/usr/local`), or an upgrade keeps the old ones.
- Agents run as the container user and can reach every mounted folder.
- A bind-mounted folder keeps its owner from the host. Give each one to uid 1000 (`chown -R 1000:1000`), whether it is for `/config`, `/state`, `/home/perch` or `/workspace`; the container stops with a message when it cannot use `/config` or `/state`. Named volumes need nothing.
- Back up the `/config` and `/state` volumes (`/home/perch` holds credentials, so treat a copy of it as a secret). Upgrading is pulling a new image and recreating the container.
- Verify an image before you run it. Images are signed with cosign (keyless, GitHub OIDC) and carry an SBOM and provenance:

  ```sh
  cosign verify ghcr.io/elyesghazel/perch:edge \
    --certificate-oidc-issuer https://token.actions.githubusercontent.com \
    --certificate-identity-regexp '^https://github\.com/elyesghazel/perch/\.github/workflows/docker\.yml@refs/(heads/main|tags/v.*)$'
  docker buildx imagetools inspect ghcr.io/elyesghazel/perch:edge --format '{{ json .SBOM }}'
  docker buildx imagetools inspect ghcr.io/elyesghazel/perch:edge --format '{{ json .Provenance }}'
  ```

- Build it yourself with `docker build -t perch .` (on a small machine add `--build-arg CARGO_BUILD_JOBS=2`).

## Supported agents

| Agent | How perch runs it |
|---|---|
| Claude Code | `claude` with stream-json: approvals, plans, meters, sub-agents, profiles |
| Codex | `codex app-server`: approvals, plans, fork and edit from a reply |
| ACP agents | Any agent that speaks ACP over stdio as an `agent = "acp"` preset. OpenCode (`opencode acp`) is the built-in one; others such as Gemini CLI or Goose take a preset with their ACP command |
| Local models | Setup finds Ollama and LM Studio and can install a pinned OpenCode that uses them, or an OpenAI-compatible URL |
| Anything else | Any terminal program in a pane, with rings from bells, notifications or `perch notify` |

## Docs

- [Agents, schedules, profiles and watchers](docs/agents.md): the MCP tools agents use to start sub-agents, guardrails, the CLI, schedules, `@profile` rooms and watchers.
- [Terminal client, rings and keys](docs/terminal.md): what rings an agent, desktop notifications over ssh, the key table.
- [Running the daemon](docs/server.md): systemd service, remote access through `tailscale serve`, the web client, the remote MCP connector, dictation and the config file.
- [Desktop app](docs/desktop.md): the Tauri window onto the web client, several environments, the tray and updates.
- [History export](docs/history-export.md): agent history as JSONL for other tools.

## Status

Version 0.2.0. Early, and moving. The daemon owns the agents, so clients can detach and reattach, and the systemd user service keeps it running across ssh logouts. perch was called amux: the old config folder and `AMUX_*` variables still work for now.

## License

MIT
