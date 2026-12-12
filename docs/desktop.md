# Desktop app

[Back to the README](../README.md)

## Install and open

```sh
curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | sh
```

Then open **perch** from your app launcher. Releases carry the Linux desktop
app (x86_64 and aarch64) next to the `perch` command; `get.sh` puts both into
`~/.local/bin` and adds a launcher entry and icon under `~/.local/share`. The
app uses the system's WebKitGTK 4.1; without it, and with `--no-desktop` (a
server), only `perch` is installed. A desktop build with `--source` also needs
Node.js and npm for the embedded web client. `get.sh --uninstall` removes everything it
and the app installed; your config stays.

`get.sh` downloads the latest release, which never is a pre-release. To install
one release by its tag, set `PERCH_VERSION`:

```sh
curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | PERCH_VERSION=v0.3.0-rc.1 sh
```

After an update, a daemon that is already running is still the old one. Save
your work and restart it (`systemctl --user restart perch`, or
`perch kill-server`) before opening the app.

**First launch** (no `environments.toml` yet): the app starts the daemon on
this computer, gives it a loopback listener, pairs itself and saves it as the
environment `this-computer`. No terminal and no code. With a systemd user
manager it writes and enables `~/.config/systemd/user/perch.service` (an
existing `perch.service` is only started, never changed); otherwise it runs
`perch serve --keep`, which the next launch starts again after a reboot.

Later launches use the saved desktop device when the default environment points
at this computer's daemon. The app asks the daemon over its Unix socket to
verify the listener and create a fresh session. The local window keeps its
cookies in memory only, so neither this session nor a manual pairing made in it
is written to disk. The session works only on direct loopback connections from
the daemon's Linux user, and the daemon discards it when the listener stops.
What the page itself remembers (setup done, zoom, density, shortcuts) is stored
on disk, per environment. Everything else the local window kept (cached pages,
service workers, cookies) is dropped each time it opens.
Revoke the `perch desktop` device to require a manual pairing.
Other environments keep their regular pairing flow. Automatic setup is
disabled inside perch panes. If a terminal started a socket-only daemon, the
app asks you to save your work and stop that daemon before starting the listener.

Phones, browsers and remote environments come after: see
[Phone and remote](remote.md).

## The app

`desktop/` is a Tauri 2 window onto that same web client. It doesn't bundle
the web UI. It opens the URL of a daemon, local or remote, and uses the UI
served there. It is its own Cargo workspace, so a `cargo build` at the
repository root never builds it.

**Sharp text on Linux.** The web client uses the system font on Apple and
Windows and ships Inter and JetBrains Mono (OFL) for everything else, and
draws every icon as SVG, so nothing in the page is a bitmap. If text still
looks soft, as if scaled up, the window is most likely being scaled by the
compositor:

- WebKitGTK uses GTK 3, which knows only whole scale factors. Under native
  Wayland at a fractional scale (1.25, 1.5) GTK draws at 2x and the
  compositor scales it down, which stays sharp. Check that the app really runs
  on Wayland: `GDK_BACKEND=x11` (often set to work around NVIDIA issues) puts
  it on XWayland, where the compositor scales a 1x picture up and everything
  blurs. On Hyprland, `hyprctl clients` shows `xwayland: 1` for such a window.
- If XWayland is needed, set `xwayland { force_zero_scaling = true }` in
  Hyprland and start the app with `GDK_SCALE=2` (and `GDK_DPI_SCALE=0.5` if
  the UI gets too big); then use the app's own zoom (`Ctrl+=`/`Ctrl+-`) to fine-tune.
- `WEBKIT_DISABLE_DMABUF_RENDERER=1` and `WEBKIT_DISABLE_COMPOSITING_MODE=1`
  avoid blank windows on some NVIDIA drivers; if one of them is set and text
  is blurry, try without it first.
- Font rendering itself follows fontconfig: grayscale or subpixel
  antialiasing and hinting (`hintslight`) are set there, not in the page.

On Windows, WebView2 follows the per-monitor scale and needs nothing.

Dictation records through the webview. On Linux, WebKitGTK does that with
GStreamer, so the base, good and bad plugin packages have to be installed.

From source, Linux needs the WebKitGTK development files (Debian/Ubuntu:
`libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev`, Arch: `webkit2gtk-4.1`):

```sh
cd desktop && cargo build --release
./target/release/perch-desktop vps                  # an environment from environments.toml
./target/release/perch-desktop --url https://vps.tail1234.ts.net/#pair=CODE
./target/release/perch-desktop --url http://127.0.0.1:7878   # a local daemon with [server] listen
```

A `#pair=CODE` on the command line shows up in `ps` and the shell history, so
pair right after launching: the code works only once and expires after 5
minutes.

Without arguments it opens the `default` environment, and asks which one when
none is set. URLs follow the CLI's
rules: `https://` (or `wss://`) to any host, plain `http://` only to loopback.
`http://[::1]:PORT` works only with `[server] listen = "[::1]:PORT"`: the
daemon's `Host` allowlist holds its listen address and `localhost:PORT`.
Installers (`.deb`, AppImage, MSI) come from `cargo install tauri-cli` and
`cargo tauri build` in `desktop/`.

<p align="center"><img src="../assets/readme/desktop-environments.jpg" width="840" alt="The desktop app with two environments at the top of the sidebar, each with its round trip, and the environment menu open in the status bar"></p>

**Several environments.** Every environment with a `url` in
`environments.toml` sits at the top of the sidebar with its round trip, and in
a menu at the left of the status bar; click one, press `Ctrl+Alt+1` to `9`, or
pick it in the tray. Switching opens that daemon in a fresh window. If it
doesn't answer, the app says so, with the reason, on a page of its own where
you can retry or pick another: it never opens a different environment (or a
local daemon) by itself. Each daemon is paired separately; a `#pair=CODE` in
its `url` is used the first time the app opens it. Every daemon keeps its login
in a cookie store of its own, so none sees or overwrites another's (macOS needs
version 14 for that; after an update the app may ask to pair once more). New environments are added in the file; restart the app to
pick them up.

**Desktop shortcuts.** `Ctrl+T` opens the new-thread composer, `Ctrl+Tab`
moves to the next workspace (`Ctrl+Shift+Tab` goes back) and `Ctrl+W` opens
the close confirmation when viewing a workspace.

**Updates.** A daemon that advertises a different protocol opens a desktop
page with the required update and a way to retry or choose another
environment. When the daemon needs a newer desktop app, signed builds can
check again from that page. Signed builds also check at startup and ask
before installing. Update a standalone Linux binary or distro package
through its usual installer.

To enable auto-update when packaging the desktop app, merge an overlay with
`cargo tauri build --config desktop-update.json` in `desktop/`:

```json
{
  "bundle": { "createUpdaterArtifacts": true },
  "plugins": {
    "updater": {
      "pubkey": "RELEASE_SIGNING_PUBLIC_KEY",
      "endpoints": ["https://downloads.example.net/perch/latest.json"]
    }
  }
}
```

Sign the artifacts with `TAURI_SIGNING_PRIVATE_KEY` and use a Tauri CLI that
includes the package version in the signature's trusted comment. Publish
the matching platform entries in the Tauri update manifest. The feed and
any redirected downloads must use HTTPS. The desktop app accepts newer,
version-signed artifacts for the configured public key. Linux auto-update
runs from an AppImage.

The window runs the page on the daemon's own origin, so pairing works as in a
browser tab (the device token goes into the daemon's HttpOnly cookie) and the
daemon's CSP and Origin/Host checks stay exactly as they are; no extra origin
has to be allowed. The page is treated as remote content: of Tauri it gets
four commands (draw the tray, show a notification, list the environments'
names and reachability without their URLs, switch to one of those names; no
shell or file plugins), its downloads and
permission requests (camera, screen capture, location, web notifications) are
refused except for the microphone, which dictation needs and which the
daemon's page gets without a further prompt from the app (the system's own
microphone setting still applies), and it can't navigate away from the daemon's
origin. Every daemon you list can ask to switch to another (at most once every
two seconds, and never over a switch of yours that is still connecting), so
list only daemons you trust. A web link that asks for a
new window opens in the system browser, at most one per second; any other
attempt to leave is dropped. The daemon's cookie is renewed while the app is
in use, so the app stays paired across restarts and has to pair again after 30
days without use, or once its device is revoked.

When an agent needs you or finishes and you aren't looking at its pane, the
app raises a native notification. Clicking it shows the window and opens the
pane.

The tray shows the open ring, with an amber dot and a count when an agent needs
you. Settings, Tray in the app chooses what its menu lists: the needs-you list
(default), working count, usage, latency, the next scheduled run and quick
actions. Linux needs `libayatana-appindicator3` for it; without, the app runs
without a tray. Closing the window still quits the app; agents keep running in
the daemon.

The menu is the system's own (a StatusNotifierItem menu on Linux, a Win32
menu on Windows), so it can't look exactly like screen 48. What carries over:
the order and grouping, separators, the ring icons for usage, check marks for
environments and plain text for each row. What the platform can't draw: section
headings with a count badge (they are disabled rows), text in the state
colours, a second right-aligned column (the reason or reset time follows the
name instead), and the font and surfaces of the app. On Linux the panel
(waybar, GNOME Shell, KDE) draws the menu; most panels show no tooltip on
hover and open the menu on any click, so the left click can't open the window
there.

