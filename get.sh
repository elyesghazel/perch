#!/bin/sh
# Install or update perch:
#
#   curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | sh
#
# Downloads the static perch and the desktop app from the latest GitHub release
# into ~/.local/bin (x86_64 and aarch64 Linux), or builds them with cargo when
# there's no build for this machine. The desktop app also gets a launcher entry
# and icons in ~/.local/share. Run it again to update.
#
# Run this as your own user, the same account that installs and signs in
# to your agent CLIs. The daemon runs as that user, including when started
# by the systemd user service. Docker has its own user and CLI sign-ins.
#
#   … | sh -s -- --uninstall      remove perch (your config stays)
#   … | sh -s -- --source         build from source instead of downloading
#   … | sh -s -- --desktop        install the command and desktop app
#   … | sh -s -- --cli            install the CLI and TUI (--no-desktop also works)
#   … | sh -s -- --server         install the command and start a systemd user service
#   … | sh -s -- --yes            use the unattended default (command and desktop)
#
# Without a mode flag, a terminal gets a choice and confirmation. With no
# terminal, --yes or PERCH_YES=1, the unattended default applies.
#
# PERCH_VERSION installs one release instead of the latest, e.g. a pre-release:
#
#   curl -fsSL https://raw.githubusercontent.com/elyesghazel/perch/main/get.sh | PERCH_VERSION=v0.3.0-rc.1 sh
set -eu

REPO="elyesghazel/perch"
ROOT="${PERCH_ROOT:-$HOME/.local}"
APP_DATA="${XDG_DATA_HOME:-$HOME/.local/share}"
if [ -n "${PERCH_ROOT:-}" ]; then
    DATA="$ROOT/share"
else
    DATA="$APP_DATA"
fi
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
APP_ID="io.github.elyesghazel.perch"
VERSION="${PERCH_VERSION:-}"

say() { printf '\033[1;38;2;137;180;250m❯\033[0m %s\n' "$*"; }
die() { printf '\033[38;2;243;139;168m✗\033[0m %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

action=install
source=no
mode=
yes=${PERCH_YES:-0}
for arg in "$@"; do
    case "$arg" in
        --uninstall) action=uninstall ;;
        --source) source=yes ;;
        --desktop) mode=desktop ;;
        --cli | --no-desktop) mode=cli ;;
        --server) mode=server ;;
        --yes) yes=1 ;;
        *) die "unknown option $arg" ;;
    esac
done

bin="$ROOT/bin/perch"
app="$ROOT/bin/perch-desktop"
entry="$DATA/applications/$APP_ID.desktop"
icon_svg="$DATA/icons/hicolor/scalable/apps/$APP_ID.svg"
icon_png="$DATA/icons/hicolor/192x192/apps/$APP_ID.png"
unit="$CONFIG/systemd/user/perch.service"
server_marker='# Installed by perch get.sh'

unit_program() { sed -n 's/^ExecStart="\([^"]*\)".*/\1/p' "$unit"; }

own_server_unit() {
    [ -f "$unit" ] && [ ! -L "$unit" ] &&
        [ "$(head -n 1 "$unit")" = "$server_marker" ] && [ "$(unit_program)" = "$bin" ]
}

unused_desktop_unit() {
    [ -f "$unit" ] && head -n 1 "$unit" | grep -q '^# Installed by perch desktop' || return 1
    served=$(unit_program)
    [ -z "$served" ] || [ ! -e "$served" ]
}

if [ "$action" = uninstall ]; then
    rm -f "$bin" "$app" "$entry" "$icon_svg" "$icon_png"
    # The app's own data: its web cache and the logins of remote environments.
    # Another install under ~/.local shares it. The local device stays paired
    # until `perch devices revoke`.
    if [ ! -e "$HOME/.local/bin/perch-desktop" ]; then
        rm -rf "${APP_DATA:?}/$APP_ID"
    fi
    # Keep manually configured units and units belonging to another install.
    if own_server_unit || unused_desktop_unit; then
        running=no
        if has systemctl; then
            if systemctl --user is-active --quiet perch.service 2>/dev/null; then running=yes; fi
            systemctl --user disable perch.service >/dev/null 2>&1 || true
        fi
        rm -f "$unit"
        if has systemctl; then systemctl --user daemon-reload >/dev/null 2>&1 || true; fi
        if [ "$running" = yes ]; then
            say "the perch daemon is still running with its agents; stop it with: systemctl --user stop perch.service"
        fi
    fi
    say "perch removed. Your config is still in $CONFIG/perch"
    exit 0
fi

[ "$(uname -s)" = Linux ] || die "perch is for Linux (macOS: build it with cargo, untested)"
# A tag, and nothing that could change the address or pass for an option.
case "$VERSION" in
    -* | .* | *[!A-Za-z0-9._+-]*) die "PERCH_VERSION is a release tag like v0.3.0" ;;
esac

server_note() {
    printf '%s\n' \
        'For remote access, run perch remote on --method tailscale (sets up tailscale serve over HTTPS).' \
        'Then run perch pair --label phone to create a single-use pairing link.'
}

choose_install() {
    default=2
    case "${XDG_SESSION_TYPE:-}" in
        wayland | x11) default=1 ;;
        *) if [ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}${XDG_CURRENT_DESKTOP:-}" ]; then default=1; fi ;;
    esac
    printf '%s\n' 'What would you like to install?' \
        '  1) Desktop app (includes CLI and TUI)' \
        '  2) CLI and TUI only' \
        '  3) Server (systemd user service on 127.0.0.1)'
    while :; do
        printf 'Choose an option [%s]: ' "$default"
        IFS= read -r choice || return 1
        case "${choice:-$default}" in
            1) mode=desktop; break ;;
            2) mode=cli; break ;;
            3) mode=server; break ;;
            *) printf '%s\n' 'Enter 1, 2 or 3.' ;;
        esac
    done
    printf '\nWill install:\n  CLI and TUI: %s\n' "$bin"
    case "$mode" in
        desktop)
            printf '  Desktop app: %s\n  Launcher: %s\n  Icons: %s\n         %s\n' \
                "$app" "$entry" "$icon_svg" "$icon_png"
            ;;
        server)
            printf '  Systemd user service: %s (enable and start)\n' "$unit"
            printf '%s\n' '  The daemon saves its loopback setting in the perch config when needed.'
            server_note
            ;;
    esac
    printf 'Proceed with installation? [y/N] '
    IFS= read -r answer || return 1
    case "$answer" in
        [yY] | [yY][eE][sS]) return 0 ;;
        *) return 1 ;;
    esac
}

if [ -z "$mode" ] && [ "$yes" != 1 ]; then
    # In a pipeline stdin carries this script. Open the controlling terminal
    # for the dialogue without consuming any of that input.
    if [ -t 0 ]; then
        choose_install >&2 || { say "installation cancelled"; exit 0; }
    elif [ -t 3 ] 2>/dev/null 3</dev/tty; then
        choose_install </dev/tty >/dev/tty || { say "installation cancelled"; exit 0; }
    fi
fi
mode=${mode:-desktop}
desktop=no
if [ "$mode" = desktop ]; then desktop=yes; fi

if [ "$mode" = server ]; then
    # Keep existing services intact, including ones from other installs.
    case "$bin" in
        *'"'* | *'$'* | *\\* | *%* | *[[:cntrl:]]*)
            die "can't write $bin into a systemd user service" ;;
        /*) ;;
        *) die "server mode needs an absolute install path" ;;
    esac
    if ! has systemctl || ! systemctl --user show-environment >/dev/null 2>&1; then
        die "server mode needs a running systemd user manager"
    fi
    if [ -e "$unit" ] || [ -L "$unit" ] ||
        systemctl --user cat perch.service >/dev/null 2>&1; then
        own_server_unit || die "an existing perch.service is configured; use --cli to update the command only"
    fi
fi

mkdir -p "$ROOT/bin"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' 0

arch=$(uname -m)
case "$arch" in
    x86_64 | amd64) arch=x86_64 ;;
    aarch64 | arm64) arch=aarch64 ;;
    *) arch="" ;;
esac

# fetch NAME URL: download NAME-<arch>-linux.tar.gz, check it and unpack it
# into $tmp. Fails when there is nothing to download.
fetch() {
    curl -fsSL "$2" -o "$tmp/$1.tar.gz" && curl -fsSL "$2.sha256" -o "$tmp/$1.tar.gz.sha256" || return 1
    (cd "$tmp" && sed "s/ .*/  $1.tar.gz/" "$1.tar.gz.sha256" | sha256sum -c --quiet) || die "the download is damaged; try again"
    tar xzf "$tmp/$1.tar.gz" -C "$tmp"
}

# put FILE DEST MODE: replace DEST in one step, so a running binary is fine.
put() {
    mkdir -p "$(dirname "$2")"
    install -m "$3" "$1" "$2.new" && mv "$2.new" "$2"
}

# launcher DIR_WITH_ICONS: the entry app launchers read, and the icons.
launcher() {
    put "$1/perch.svg" "$icon_svg" 644
    put "$1/icon-192.png" "$icon_png" 644
    case "$app" in
        *'"'* | *'`'* | *'$'* | *\\* | *%*)
            say "no launcher entry: $app has characters a .desktop file can't hold"
            return ;;
    esac
    cat >"$tmp/entry" <<ENTRY
[Desktop Entry]
Type=Application
Name=perch
Comment=Run coding agents and steer them
Exec="$app"
Icon=$APP_ID
Terminal=false
Categories=Development;
StartupWMClass=perch-desktop
ENTRY
    put "$tmp/entry" "$entry" 644
    say "installed the desktop app to $app: open perch from your app launcher"
}

# The desktop app uses the system's WebKitGTK, so it only goes in if it starts.
install_app() {
    if "$1/perch-desktop" --help >/dev/null 2>&1; then
        put "$1/perch-desktop" "$app" 755
        launcher "$2"
    else
        say "skipped the desktop app: it needs WebKitGTK 4.1 (Debian/Ubuntu: libwebkit2gtk-4.1-0 libayatana-appindicator3-1, Arch: webkit2gtk-4.1 libayatana-appindicator); install them and run this again"
    fi
}

got=no
if [ "$source" = no ] && [ -n "$arch" ] && has curl; then
    say "downloading perch ${VERSION:+$VERSION }($arch)"
    if [ -n "$VERSION" ]; then
        base="https://github.com/$REPO/releases/download/$VERSION"
    else
        base="https://github.com/$REPO/releases/latest/download"
    fi
    if fetch perch "${PERCH_URL:-$base/perch-$arch-linux.tar.gz}"; then
        if "$tmp/perch-$arch-linux/perch" --version >/dev/null 2>&1; then
            put "$tmp/perch-$arch-linux/perch" "$bin" 755
            got=yes
        fi
    else
        say "no ready-built perch to download, building it instead"
    fi
    if [ "$got" = yes ] && [ "$desktop" = yes ]; then
        if fetch perch-desktop "${PERCH_DESKTOP_URL:-$base/perch-desktop-$arch-linux.tar.gz}"; then
            d="$tmp/perch-desktop-$arch-linux"
            install_app "$d" "$d"
        else
            say "this release has no desktop app for $arch (--source builds one)"
        fi
    fi
fi

if [ "$got" = no ]; then
    has cargo || die "building perch needs Rust: https://rustup.rs, then run this again"
    has git || die "building perch needs git"
    say "building perch with cargo (takes a minute)"
    # A pinned version is built from its own tag, never from main.
    git clone -q --depth 1 ${VERSION:+--branch "$VERSION"} "https://github.com/$REPO" "$tmp/src"
    if [ "$desktop" = yes ]; then
        if ! has pkg-config || ! pkg-config --exists webkit2gtk-4.1; then
            say "skipped the desktop app: building it needs the WebKitGTK 4.1 development files"
            desktop=no
        elif ! has npm; then
            say "skipped the desktop app: building its embedded web client needs Node.js and npm"
            desktop=no
        else
            say "building the desktop app's embedded web client"
            (cd "$tmp/src/web" && npm ci --ignore-scripts && npm run build)
        fi
    fi
    (cd "$tmp/src" && cargo build --release --locked)
    put "$tmp/src/target/release/perch" "$bin" 755
    if [ "$desktop" = yes ]; then
        say "building the desktop app (takes a few minutes)"
        if (cd "$tmp/src/desktop" && cargo build --release --locked); then
            install_app "$tmp/src/desktop/target/release" "$tmp/src/assets"
        else
            say "the desktop app did not build; perch itself is installed"
        fi
    fi
fi

install_server() {
    if [ ! -f "$unit" ]; then
        mkdir -p "$(dirname "$unit")"
        # Noclobber also protects a manual unit created during the download.
        (set -C; cat >"$unit") <<UNIT
$server_marker
[Unit]
Description=perch daemon (default environment)

[Service]
Type=exec
ExecStart="$bin" serve --env default --keep
UnsetEnvironment=PERCH_ALLOW_NON_LOOPBACK_LISTEN
Restart=on-failure
KillMode=control-group

[Install]
WantedBy=default.target
UNIT
    fi
    systemctl --user daemon-reload
    systemctl --user enable --now "$unit"

    # The service is started as soon as it execs. Wait for its local socket
    # before asking the daemon to set up its loopback listener.
    attempts=0
    until status=$("$bin" -L default remote status 2>/dev/null); do
        attempts=$((attempts + 1))
        [ "$attempts" -lt 10 ] || die "the perch daemon did not become ready; check systemctl --user status perch.service"
        sleep 1
    done
    if ! printf '%s\n' "$status" | grep -q '^[[:space:]]*listen[[:space:]]'; then
        "$bin" -L default remote on --method local
    fi
    say "installed the systemd user service at $unit"
    server_note
}

say "installed $("$bin" --version) to $bin"
case ":$PATH:" in
    *":$ROOT/bin:"*) ;;
    *) say "add $ROOT/bin to your PATH, e.g. echo 'export PATH=\"$ROOT/bin:\$PATH\"' >> ~/.bashrc" ;;
esac
if [ -e "$ROOT/bin/amux" ]; then say "amux is now perch; the old amux binary can be removed"; fi
if [ "$mode" = server ]; then
    install_server
elif [ -x "$app" ]; then
    say "open perch from your app launcher, or in this terminal: perch"
else
    say "start it with: perch   (or: perch claude)"
fi
