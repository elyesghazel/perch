#!/bin/bash
# The real desktop app (Tauri) in a private Xvfb display at 2x, paired to the demo daemon,
# with two environments, then the screenshots for docs/desktop.md and docs/server.md.
# Needs desktop/target/release/perch-desktop and Xvfb + xdotool in /tmp/perch-demo/xvfb (see README).
. /tmp/perch-demo/env.sh; D=/tmp/perch-demo; XD=$D/xvfb; export LD_LIBRARY_PATH=$XD/usr/lib
APP=${APP:-$D/src/desktop/target/release/perch-desktop}
pkill -f perch-desktop; pkill -f 'Xvfb :77'; pkill -f 'perch -L server pair'; sleep 1
rm -rf $XDG_DATA_HOME/io.github.elyesghazel.perch $XDG_CACHE_HOME/io.github.elyesghazel.perch   # fresh app profile: unpaired, setup not done
for id in $(perch -L server devices | awk '$2 ~ /^desktop[0-9]$/ {print $1}'); do perch -L server devices revoke $id >/dev/null; done
# a pairing code lives only while `perch pair` runs
for n in 1 2; do setsid perch -L server pair --label desktop$n > $D/pair$n.out 2>&1 < /dev/null & done; sleep 2
C1=$(grep -oE '#pair=[A-Za-z0-9_-]+' $D/pair1.out | head -1); C2=$(grep -oE '#pair=[A-Za-z0-9_-]+' $D/pair2.out | head -1)
printf 'default = "server"\n\n[server]\nurl = "http://127.0.0.1:7979/%s"\n\n[workstation]\nurl = "http://localhost:7979/%s"\n' "$C1" "$C2" > $PERCH_CONFIG_DIR/environments.toml
setsid $XD/usr/bin/Xvfb :77 -screen 0 2880x1800x24 -nolisten tcp > $XD/x.log 2>&1 < /dev/null & XPID=$!; sleep 1.5
unset WAYLAND_DISPLAY; export DISPLAY=:77 GDK_BACKEND=x11 GDK_SCALE=2 WEBKIT_DISABLE_DMABUF_RENDERER=1 NO_AT_BRIDGE=1
setsid $APP server > $D/desk.log 2>&1 < /dev/null & APID=$!
trap 'kill $APID $XPID 2>/dev/null; pkill -f "perch -L server pair"' EXIT
sleep 8
X=$XD/usr/bin/xdotool; O=$D/rec/shots2; mkdir -p $O
shot() { import -window root -crop 2560x1600+0+0 $O/$1.png; }
shot desktop-pair                                       # pairing page, code filled in from the URL
$X mousemove 1280 838 click 1; sleep 5                  # Pair; the setup dialog opens
$X mousemove 752 332 click 1; sleep 2; shot desktop-remote
$X key Escape; sleep 1.5; $X mousemove 116 1032 click 1; sleep 2.5   # the swell thread
$X mousemove 70 1572 click 1; sleep 1.5; shot desktop-envmenu        # environment menu in the status bar
