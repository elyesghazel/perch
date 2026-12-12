# Install and first run

[Back to the README](../README.md)

## The installer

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
Run it again to update, or use `... | sh -s -- --uninstall` to remove the
installed files and keep your config. To install with cargo, run
`cargo install --git https://github.com/elyesghazel/perch`.

`get.sh` downloads the latest release, which never is a pre-release. To install
one release by its tag, set `PERCH_VERSION`, for example `PERCH_VERSION=v0.3.0-rc.9`.

Install and run perch as your own user, using the systemd user service for a
background daemon. Install and sign in to your agent CLIs under that same
account. A separate system user has its own home directory and may have a
different PATH. Docker uses a dedicated account inside the container.

## First run

With the desktop app, open **perch** from your app launcher: the first launch starts the daemon, pairs itself and walks you through setup (see [Desktop app](desktop.md)). In a terminal, run `perch`.

For the browser, phone and desktop app on another machine, give the daemon a listen address in `~/.config/perch/config.toml`, run it, and pair a device:

```toml
[server]
listen = "127.0.0.1:7878"
exit_when_empty = false
```

```sh
perch serve                   # or the systemd user service in contrib/systemd/
perch pair --label phone      # single-use link and QR code, valid for 5 minutes
```

The daemon listens on loopback only and never speaks TLS itself. To reach it from your phone, put `tailscale serve` (or another TLS proxy) in front: see [Phone and remote](remote.md). To keep it running across logouts, see [Running the daemon as a service](server.md).

## Docker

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

## Build from source

You need Rust (edition 2024, so a recent stable toolchain) and Node 22 or newer for the web client.

```sh
# web client first, so the binary embeds it (without it you get a placeholder page)
cd web && npm ci && npm run build && cd ..
cargo build --release
```

On a small machine, cap the parallel jobs: `cargo build -j 2`. The desktop app is a separate workspace: `cd desktop && cargo build --release` (see [Desktop app](desktop.md) for its requirements). More in [CONTRIBUTING.md](../CONTRIBUTING.md).
