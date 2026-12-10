# Running the daemon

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
`perch-with-agents` as the image in the [README's Docker instructions](../README.md#docker).
With the container running as `perch`, sign in to each CLI you use:

```sh
docker exec -it perch claude auth login
docker exec -it perch codex login --device-auth
```

Keep the `perch-home` volume mounted at `/home/perch` to retain the sign-ins
across container replacements. Keep credentials out of the image.

## Remote access via tailscale serve

<p align="center"><img src="../assets/readme/remote-access.jpg" width="640" alt="The setup step Remote access: Tailscale (recommended), local network only, own domain, or only this machine"></p>

The first run of the web client or desktop app asks how other devices reach the daemon (later in Settings, Remote access). To set it up by hand:

The daemon only listens on loopback (the one exception is the container image, whose entrypoint sets `PERCH_ALLOW_NON_LOOPBACK_LISTEN=1`, see the README) and never speaks TLS itself. `tailscale serve`
terminates TLS with a valid certificate for `https://<machine>.<tailnet>.ts.net`
and forwards to it. On the server, in `~/.config/perch/config.toml`:

```toml
[server]
listen = "127.0.0.1:7878"
public_url = "https://<machine>.<tailnet>.ts.net"
```

```sh
systemctl --user restart perch
tailscale serve --bg --https=443 http://127.0.0.1:7878
perch pair --label laptop          # prints a single-use code
```

On the client:

```sh
perch pair --redeem CODE -e vps --url https://<machine>.<tailnet>.ts.net
perch -e vps
```

The client verifies the certificate against the webpki roots; there is no
insecure flag. Plain `http://` / `ws://` URLs are accepted for 127.0.0.1, ::1
and localhost only, so a device token never crosses the network unencrypted.

## Providers tab

Settings, Providers shows Claude and Codex as cards: installed, signed in,
version and one main action. Sign in runs the CLI's own sign-in on the daemon
(`codex login --device-auth`, `claude auth login`) and shows its page and code
in a dialog, so no terminal is needed; the token stays with the CLI. perch does
not run installers: Install shows the documented command with a copy button.
The default agent for new tasks is `default_preset` in config.toml. Codex's
models are read from `codex app-server` (`model/list`) when the web client asks
for the presets, so they are in the model picker before any Codex agent runs.

## Web client

With `[server] listen` set, the daemon also serves a browser client at `/`.
Open the link or scan the QR code that `perch pair` prints on the phone, pick a
device name, and the page pairs itself: the token lands in an HttpOnly cookie
that no script can read. The app renews it while the device is in use, so a
phone you use stays paired; after 30 days without use the pairing ends. Pages
without a cookie show how to pair.

<p align="center">
  <img src="../assets/readme/web-client.jpg" width="560" alt="The web client: sidebar with workspaces, rooms and watchers, and the overview of every agent">
  <img src="../assets/readme/pairing.jpg" width="300" alt="The pairing page with an 8 character code and a device name">
</p>

Release binaries carry the web client. A `cargo build` embeds `web/dist` if it
exists and a placeholder page otherwise, so node is only needed for the web
client itself:

```sh
cd web && npm ci && npm run build && cd ..
cargo build --release
```

`npm run build` type-checks, bundles with Vite and gzips the assets.

## Remote MCP connector

Claude web or ChatGPT can hand tasks to perch and check on them. Turn on the
connector, put its port on the internet over https yourself (for example
`tailscale funnel 7879`), and add a watcher with the source "Remote tasks":
it fixes the folder, agent and prompt, and every task waits for your approval
in the inbox.

```toml
[connector]
listen = "127.0.0.1:7879"              # loopback only
public_url = "https://host.tailnet.ts.net"
# redirect_hosts = ["my-client.example"]  # besides claude.ai, claude.com, chatgpt.com
```

Then run `perch connector link`, add a custom connector with the URL it prints
and enter the one-time code when asked. `perch connector ls` lists clients,
`perch connector revoke ID` signs one out.

## Dictation

Every message box in the web client and desktop app has a mic button: hold
`Ctrl+Space` to talk or tap it to toggle, `Esc` cancels; on a phone, press and
hold the mic and slide away to cancel. The text lands in the box and is only
sent when you send it, unless "send after dictation" is on in Settings.

The recording is transcribed on the daemon's host, by default with
`whisper-cli` from [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on
the daemon's `PATH`, using `ggml-<size>.bin` models (`tiny`, `base`, `small`,
`medium`, `large-v3`) that you put in `~/.local/share/perch/whisper/`. perch
downloads neither. The mic shows up for paired full-scope devices only.

```toml
[dictation]
enabled = true
max_seconds = 300                     # at most 600
# models_dir = "/srv/models/whisper"
# Another engine, as an argument list (no shell). It prints the text.
# command = ["/usr/local/bin/transcribe", "{audio}", "--model", "{model}", "--lang", "{language}"]
```

perch keeps the audio in a private runtime folder only while the engine runs
and neither stores nor logs the transcript. What a custom engine does with it
is up to that engine.

## Config

`~/.config/perch/config.toml`. Every key is optional, `perch config default` prints all of them. Most can be changed live in the settings (`ctrl+b s`) and saved with `s`.

```toml
default_preset = "claude"
prefix = "ctrl+a"

[[presets]]
name = "claude"
command = ["claude"]
claude_hooks = true

[[presets]]
name = "review"
command = ["claude", "--model", "opus"]
claude_hooks = true
env = { FOO = "bar" }

[agents]
max_agents = 8
ask_before_spawn = false

[keys.prefix]
split_right = ["v"]
split_down = ["s"]

[keys.direct]
next_attention = ["alt+u", "f12"]
```

