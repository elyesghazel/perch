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
#   … | sh -s -- --no-desktop     only the perch command (a server)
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
desktop=yes
for arg in "$@"; do
    case "$arg" in
        --uninstall) action=uninstall ;;
        --source) source=yes ;;
        --no-desktop) desktop=no ;;
        *) die "unknown option $arg" ;;
    esac
done

bin="$ROOT/bin/perch"
app="$ROOT/bin/perch-desktop"
entry="$DATA/applications/$APP_ID.desktop"
icon_svg="$DATA/icons/hicolor/scalable/apps/$APP_ID.svg"
icon_png="$DATA/icons/hicolor/192x192/apps/$APP_ID.png"
unit="$CONFIG/systemd/user/perch.service"

if [ "$action" = uninstall ]; then
    rm -f "$bin" "$app" "$entry" "$icon_svg" "$icon_png"
    # The app's own data: its web cache and the logins of remote environments.
    # Another install under ~/.local shares it. The local device stays paired
    # until `perch devices revoke`.
    if [ ! -e "$HOME/.local/bin/perch-desktop" ]; then
        rm -rf "${APP_DATA:?}/$APP_ID"
    fi
    # Only the service the desktop app installed; one you set up yourself stays.
    # And only while it runs nothing: another install's service keeps its perch.
    served=
    if [ -f "$unit" ]; then served=$(sed -n 's/^ExecStart="\([^"]*\)".*/\1/p' "$unit"); fi
    if [ -f "$unit" ] && head -n 1 "$unit" | grep -q '^# Installed by perch desktop' &&
        { [ -z "$served" ] || [ ! -e "$served" ]; }; then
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
mkdir -p "$ROOT/bin"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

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

say "installed $("$bin" --version) to $bin"
case ":$PATH:" in
    *":$ROOT/bin:"*) ;;
    *) say "add $ROOT/bin to your PATH, e.g. echo 'export PATH=\"$ROOT/bin:\$PATH\"' >> ~/.bashrc" ;;
esac
if [ -e "$ROOT/bin/amux" ]; then say "amux is now perch; the old amux binary can be removed"; fi
if [ -x "$app" ]; then
    say "open perch from your app launcher, or in this terminal: perch"
else
    say "start it with: perch   (or: perch claude)"
fi
