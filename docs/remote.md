# Phone and remote

[Back to the README](../README.md)

Pair a phone, a browser or another computer with the daemon, then reach it over HTTPS. The daemon listens on loopback only, so something in front of it (usually `tailscale serve`) provides TLS. `perch remote on` sets up the loopback listener and, by default, `tailscale serve` for you; the sections below show the manual steps. Pairing codes come from `perch pair` and are valid for 5 minutes.

## Remote access via tailscale serve

<p align="center"><img src="../assets/readme/remote-access.jpg" width="640" alt="The setup step Remote access: Tailscale (recommended), local network only, own domain, or only this machine"></p>

The first run of the web client or desktop app asks how other devices reach the daemon (later in Settings, Remote access). To set it up by hand:

The daemon only listens on loopback (the one exception is the container image, whose entrypoint sets `PERCH_ALLOW_NON_LOOPBACK_LISTEN=1`, see [Docker](install.md#docker)) and never speaks TLS itself. `tailscale serve`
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

