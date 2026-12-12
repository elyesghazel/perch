# Troubleshooting and FAQ

[Back to the README](../README.md)

## A provider shows as unavailable or not installed

Setup or Settings, Providers names the user, HOME and PATH it looked in. A systemd user service can have a different PATH from your interactive shell. If the CLI belongs to the right account, set its absolute path as the first entry in the preset's `command`. If the CLI and its sign-in belong to a different account, run perch as that user, or install and sign in as the account that runs perch. See [Providers](providers.md).

## I updated, but nothing changed

A daemon that is already running is still the old one. Save your work and restart it (`systemctl --user restart perch`, or `perch kill-server`) before opening the app.

## My phone can't pair

- A pairing code is single-use and valid for 5 minutes. Run `perch pair --label phone` again.
- The phone needs an HTTPS address. Put `tailscale serve` or another TLS proxy in front of the loopback listener and set `public_url`: see [Phone and remote](remote.md).
- In Docker, open exactly `http://localhost:7878`: that is the `public_url` the image's default config names, and the daemon accepts no other host name.
- A pairing ends after 30 days without use. Pair again, or check `perch devices ls`.

## The daemon stops when I log out

Use the systemd user service and `loginctl enable-linger "$USER"`, and set `exit_when_empty = false` under `[server]`: see [Running the daemon as a service](server.md).

## Docker: permission errors on a mounted folder

A bind-mounted folder keeps its owner from the host. Give each one to uid 1000 (`chown -R 1000:1000`), whether it is for `/config`, `/state`, `/home/perch` or `/workspace`. Named volumes need nothing. Keep the `perch-home` volume, or every upgrade loses your agent sign-ins: see [Docker](install.md#docker).

## Dictation or the microphone does not work

The mic button shows up for paired full-scope devices only, and needs `whisper-cli` and a `ggml-<size>.bin` model: see [Dictation](settings.md#dictation). In the desktop app on Linux, recording uses GStreamer, so the base, good and bad plugin packages have to be installed.

## Text in the desktop app looks soft

The window is most likely being scaled by the compositor. Check that it runs on native Wayland and not XWayland: see [Sharp text on Linux](desktop.md#the-app).

## The desktop window is blank on NVIDIA

Try `WEBKIT_DISABLE_DMABUF_RENDERER=1` or `WEBKIT_DISABLE_COMPOSITING_MODE=1`, and remove them again if text gets blurry.

## What happened to amux?

perch was called amux. The old config folder and `AMUX_*` variables still work for now.

## Does perch see my API keys or tokens?

No. Sign in runs the agent CLI's own sign-in on the daemon and the token stays with the CLI. See [Security](security.md).
