#!/bin/bash
# The real desktop app (Tauri) in a private Xvfb display at 2x, paired to the demo daemon,
# with two environments, then the screenshots for docs/desktop.md and docs/server.md.
# Needs desktop/target/release/perch-desktop and Xvfb + xdotool in /tmp/perch-demo/xvfb (see README).
#
# Never stops anything by name: a perch or perch-desktop you run yourself must survive this.
# Only the PIDs this script started (recorded in $PIDF with their executable) are stopped.
. /tmp/perch-demo/env.sh; D=/tmp/perch-demo; XD=$D/xvfb; export LD_LIBRARY_PATH=$XD/usr/lib
case "$HOME:$PERCH_CONFIG_DIR" in /tmp/perch-demo/*:/tmp/perch-demo/*) ;; *) echo "not the demo env"; exit 1;; esac
APP=${APP:-$D/src/desktop/target/release/perch-desktop}
PERCH=$(readlink -f "$(command -v perch)"); case "$PERCH" in /tmp/perch-demo/*) ;; *) echo "perch is not the demo build"; exit 1;; esac
PIDF=$D/desk.pids

# stop what an earlier run of this script left behind: only recorded PIDs whose executable still matches
stop_ours() {
  [ -f "$PIDF" ] || return 0
  while read -r pid exe; do
    [ -n "$pid" ] && [ "$(readlink -f /proc/$pid/exe 2>/dev/null)" = "$exe" ] && kill "$pid"
  done < "$PIDF"
  rm -f "$PIDF"
}
started() { echo "$1 $(readlink -f "$2")" >> "$PIDF"; }
stop_ours; sleep 1
trap stop_ours EXIT

rm -rf "$XDG_DATA_HOME/io.github.elyesghazel.perch" "$XDG_CACHE_HOME/io.github.elyesghazel.perch"   # fresh demo app profile (inside the demo HOME)
for id in $(perch -L server devices | awk '$2 ~ /^desktop[0-9]$/ {print $1}'); do perch -L server devices revoke "$id" >/dev/null; done
# a pairing code lives only while `perch pair` runs
for n in 1 2; do "$PERCH" -L server pair --label desktop$n > $D/pair$n.out 2>&1 < /dev/null & started $! "$PERCH"; done; sleep 2
C1=$(grep -oE '#pair=[A-Za-z0-9_-]+' $D/pair1.out | head -1); C2=$(grep -oE '#pair=[A-Za-z0-9_-]+' $D/pair2.out | head -1)
printf 'default = "server"\n\n[server]\nurl = "http://127.0.0.1:7979/%s"\n\n[workstation]\nurl = "http://localhost:7979/%s"\n' "$C1" "$C2" > "$PERCH_CONFIG_DIR/environments.toml"
"$XD/usr/bin/Xvfb" :77 -screen 0 2880x1800x24 -nolisten tcp > $XD/x.log 2>&1 < /dev/null & started $! "$XD/usr/bin/Xvfb"; sleep 1.5
unset WAYLAND_DISPLAY; export DISPLAY=:77 GDK_BACKEND=x11 GDK_SCALE=2 WEBKIT_DISABLE_DMABUF_RENDERER=1 NO_AT_BRIDGE=1
"$APP" server > $D/desk.log 2>&1 < /dev/null & started $! "$APP"
sleep 8
X=$XD/usr/bin/xdotool; O=$D/rec/shots2; mkdir -p $O
shot() { import -window root -crop 2560x1600+0+0 $O/$1.png; }
shot desktop-pair                                       # pairing page, code filled in from the URL
$X mousemove 1280 838 click 1; sleep 5                  # Pair; the setup dialog opens
$X mousemove 752 332 click 1; sleep 2; shot desktop-remote
$X key Escape; sleep 1.5; $X mousemove 116 1032 click 1; sleep 2.5   # the swell thread
$X mousemove 70 1572 click 1; sleep 1.5; shot desktop-envmenu        # environment menu in the status bar
