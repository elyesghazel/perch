# Running the daemon as a service

[Back to the README](../README.md)

## Run as a service

Run perch as your own user with a systemd user service. Use the same host
account you use to install and sign in to Claude Code, Codex or your ACP agent.
A separate system user has its own home and may have a different PATH.

On a Linux host with systemd, install perch at `~/.local/bin/perch`. In the
config file shown by `perch config path`, set
`exit_when_empty = false` under `[server]` so the daemon stays up after the last
pane closes:

```toml
[server]
exit_when_empty = false
```

Run these commands from the perch checkout as the user who will run the daemon:

```sh
install -Dm644 contrib/systemd/perch.service ~/.config/systemd/user/perch.service
loginctl enable-linger "$USER"
systemctl --user enable --now perch
perch ls
```

Linger keeps the user manager running after SSH logout. From an SSH session on
the same host, run `perch` to attach to the default environment and press
`ctrl+b d` to detach. `systemctl --user stop perch` also ends its panes.

For a separate environment, install `contrib/systemd/perch@.service` in the same
directory, enable it with `systemctl --user enable --now perch@work`, and attach
with `perch -L work`.

If Setup or Settings → Providers says a CLI is unavailable, check the user,
HOME and PATH in the message. A user service can have a different PATH from
your interactive shell. If the CLI belongs to the right account, set its
absolute path as the first entry in the preset's `command` (CLI path in
Providers). If the CLI and its sign-in belong to a different account, run
perch as that user or install and sign in as the account running perch.

## Adding agent CLIs to the container

Docker runs perch as the container's `perch` user (uid 1000). Install the CLIs
in the container and sign in as that user. Host installations and sign-ins
are outside the container.

For example, save this as `Dockerfile.agents` to add Claude Code and Codex:

```dockerfile
FROM node:22-bookworm-slim AS node
FROM ghcr.io/elyesghazel/perch:edge
USER root
COPY --from=node /usr/local/ /usr/local/
RUN npm install -g @anthropic-ai/claude-code @openai/codex
USER perch
```

Build with `docker build -f Dockerfile.agents -t perch-with-agents .` and use
`perch-with-agents` as the image in the [Docker instructions](install.md#docker).
With the container running as `perch`, sign in to each CLI you use:

```sh
docker exec -it perch claude auth login
docker exec -it perch codex login --device-auth
```

Keep the `perch-home` volume mounted at `/home/perch` to retain the sign-ins
across container replacements. Keep credentials out of the image.

To reach the daemon from other devices, see [Phone and remote](remote.md). Settings and the config file are in [Settings](settings.md).
