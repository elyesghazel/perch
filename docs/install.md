# Install and first run

[Back to the README](../README.md)

perch runs your coding agents (like Claude Code or Codex) in the background and lets you steer them from any device. This page helps you pick a setup and gives you the steps for it.

## Which setup do you want?

| Pick this | If you want | Steps |
|---|---|---|
| **Just my computer** | perch and the agents on one machine, with a desktop app | [Linux](#linux-desktop-app) or [Windows](#windows) |
| **A server I reach from anywhere** | agents that keep working when your laptop is closed. perch runs on a VPS or a home server, and you connect from the desktop app, a browser or your phone | [Server](#server-linux) |
| **Phone** | to approve and answer from your phone. Nothing to install: you open perch from your server | [Phone](#phone) |

<p align="center">
  <img src="assets/setup-computer.svg" width="250" alt="Just my computer: the desktop app, perch and the agents all run on one computer">
  <img src="assets/setup-server.svg" width="250" alt="A server: perch and the agents run on the server, and a laptop, the desktop app and a phone connect to it">
  <img src="assets/setup-phone.svg" width="250" alt="Phone: open perch from your server in the phone's browser and add it to the home screen">
</p>

macOS is not supported yet.

## Before you start

Until version 0.3.0 is released, the installer needs the version in the command. Every command below includes it as `PERCH_VERSION=v0.3.0-rc.9`. When 0.3.0 is out you can drop that part.

You also need an agent to run, such as Claude Code or Codex, installed and signed in as the same user that installs perch. perch uses their sign-in and never sees your password or token.

## Linux desktop app

1. Run the installer in a terminal:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | PERCH_VERSION=v0.3.0-rc.9 sh
   ```

   It asks what to install. Choose **1) Desktop app**, then confirm. It ends with a line saying the desktop app is installed.
2. Open **perch** from your app launcher. The first time, it starts perch in the background and connects to it by itself. You do not need a code.
3. Sign in to an agent: open **Settings, Providers**. Each provider shows whether it is installed and signed in. **Sign in** shows a page and a code to enter in your browser. If a provider is not installed, **Install** shows the command to run.
4. Press **New thread**, pick a folder, describe the task and send. You should see the agent's plan and tool calls appear.

It worked if the app opens and the Providers page shows your agent as signed in.

The desktop app needs WebKitGTK 4.1 on your system. If the installer says it skipped the app, it names the packages to install (Debian and Ubuntu: `libwebkit2gtk-4.1-0 libayatana-appindicator3-1`, Arch: `webkit2gtk-4.1 libayatana-appindicator`). Install them and run the installer again.

Prefer the terminal? Choose **2) CLI and TUI only** and then run `perch`. Keys are in [CLI and terminal client](cli.md).

## Windows

The Windows desktop app connects to perch running on a server. It does not install the agents for you.

1. Open the [latest release](https://github.com/elyesghazel/perch/releases) and download `perch-desktop-x86_64-windows.msi`. Releases marked "Pre-release" are fine for now.
2. Run the file and finish the installer. Open **perch** from the Start menu.
3. [Set up a server](#server-linux), then create a pairing code there with `perch pair --label windows`.
4. The easiest way in is your browser: open the pairing link from step 3. To use the desktop app instead, start it with that link, as shown in [Desktop app](desktop.md).

It worked if you see your threads from the server.

## Server (Linux)

Use this on a VPS or a home server. You need a Linux machine with systemd, an agent installed and signed in on it, and [Tailscale](https://tailscale.com) if you want to reach it from outside your home.

1. Install perch as a server. "Server" means perch starts with the machine and keeps running after you log out:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | PERCH_VERSION=v0.3.0-rc.9 sh -s -- --server
   ```

   When it is done, `systemctl --user status perch` shows **active (running)**.
2. Sign in to your agent on the server, as the same user. For example `claude auth login` or `codex login --device-auth`.
3. Let other devices connect. This turns on a private HTTPS address through Tailscale:

   ```sh
   perch remote on
   perch remote
   ```

   The second command shows whether other devices can connect, and how.
4. Create a pairing code for your first device (see below).

To keep the server running after you log out of ssh, run `loginctl enable-linger "$USER"` once. More about the service is in [Running the daemon as a service](server.md).

## Connect another device

A pairing code connects one device to your server. Each code works once and lasts 5 minutes.

<p align="center"><img src="assets/pairing.svg" width="720" alt="Step 1: the server shows a pairing code and a QR code. Step 2: you type the code or scan the QR on the new device. Step 3: the device is paired"></p>

1. On the server, run:

   ```sh
   perch pair --label laptop
   ```

   It prints a link and a QR code.
2. On the new device, open the link, or scan the QR code with its camera. The page pairs itself and shows perch.
3. On another computer's terminal, you can instead use the code with `perch pair --redeem CODE --url https://YOUR-SERVER-ADDRESS -e myserver` and then `perch -e myserver`.

It worked if the new device shows your threads. Name each device with `--label` so you can tell them apart in `perch devices ls`. Remove one with `perch devices revoke NAME`.

## Phone

You do not install anything from a store. You open perch from your server and add it to your home screen.

1. Finish the [server setup](#server-linux) above.
2. On the server, run `perch pair --label phone`. Open the link on your phone, or scan the QR code.
3. Add it to your home screen:
   - **iPhone** (Safari): tap Share, then **Add to Home Screen**.
   - **Android** (Chrome): open the menu, then **Install app** or **Add to Home screen**.

It worked if perch opens from its own icon and shows your threads. When an agent needs you, it shows on Home.

## Update

Run the installer again. Then restart perch so the new version runs: `systemctl --user restart perch`, or `perch kill-server` if you use it from a terminal.

## Uninstall

```sh
curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | sh -s -- --uninstall
```

This removes the program and keeps your settings in `~/.config/perch`.

## Advanced

### Installer options

Add these after `sh -s --`:

| Option | What it does |
|---|---|
| `--desktop` | install the command and the desktop app, without asking |
| `--cli` | install the command and terminal client only |
| `--server` | install the command and start a systemd user service on 127.0.0.1 |
| `--yes` | use the default without asking (command and desktop app). Same as `PERCH_YES=1` |
| `--source` | build from source instead of downloading |
| `--uninstall` | remove perch and keep your config |

`PERCH_VERSION=vX.Y.Z` installs one release instead of the latest. The installer downloads the latest stable release and never a pre-release, which is why it is needed until 0.3.0. Without a terminal and without `--yes`, the installer uses the unattended default.

Files go to `~/.local/bin` (and `~/.local/share` for the launcher and icons). Releases are ready-built for x86_64 and aarch64 Linux. Elsewhere the installer builds with cargo. To install with cargo yourself: `cargo install --git https://github.com/elyesghazel/perch`.

Run perch as your own user, the one that signs in to your agent CLIs. A separate system user has its own home and may have a different PATH.

### Settings for the browser and phone client

The server install already opens a local address. If you run `perch serve` yourself, set this in `~/.config/perch/config.toml`:

```toml
[server]
listen = "127.0.0.1:7878"
exit_when_empty = false
```

```sh
perch serve                   # or the systemd user service in contrib/systemd/
```

perch never speaks HTTPS itself. For another way to put HTTPS in front of it, see [Phone and remote](remote.md).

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

- Pairing stays on and nothing in the image turns it off. The port speaks plain HTTP, so keep `127.0.0.1:` in front of the port mapping and reach the daemon from other devices through a reverse proxy or Tailscale: see [Phone and remote](remote.md).
- Other containers on the same Docker network can reach the port, so pairing is what protects it. The daemon only listens on `0.0.0.0` because the image's entrypoint starts it with `PERCH_ALLOW_NON_LOOPBACK_LISTEN=1`. Panes and derived images do not inherit it, so an image or `command:` that runs `perch serve` itself has to set it. Without it that listen address is still refused, and the opt-in never applies to the connector listener.
- Install and sign in to the agent CLIs **inside the container** as its `perch` user. The base image includes a shell, git and a pty. See [adding agent CLIs to the container](server.md#adding-agent-clis-to-the-container) for a derived image and sign-in commands.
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

### Build from source

You need Rust (a recent stable toolchain) and Node 22 or newer for the web client.

```sh
# web client first, so the binary embeds it (without it you get a placeholder page)
cd web && npm ci && npm run build && cd ..
cargo build --release
```

On a small machine, cap the parallel jobs: `cargo build -j 2`. The desktop app is a separate workspace: `cd desktop && cargo build --release` (see [Desktop app](desktop.md)). More in [CONTRIBUTING.md](../CONTRIBUTING.md).
