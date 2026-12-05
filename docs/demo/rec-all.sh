#!/bin/bash
# Seeds the demo daemon and records every clip (headless, own browser profiles).
set -e; cd /tmp/perch-demo/rec; find shots -name '*.png' -delete
export PATH=/tmp/perch-demo/rec:$PATH
bash /tmp/perch-demo/seed.sh
for s in compose:desk approve:phone ship:desk room:desk watch:desk limit:desk overview:desk phone-tour:phone; do
  n=${s%%:*}; k=${s##*:}; echo "== $n ($k)"; HIRES=1 node drive.mjs /tmp/perch-demo/rec/r-$n.mjs $k 2>&1 | grep -v "^shot"
done
# TUI clip for the promo against the same daemon
timeout 120 vhs tui/tui.tape >/dev/null 2>&1; ls -la tui/tui.mp4
# swarm needs a fresh fix/tide-timezone thread: seed again, then the TUI key tour with the sub-agents in the sidebar
bash /tmp/perch-demo/seed.sh
echo "== swarm"; HIRES=1 node drive.mjs /tmp/perch-demo/rec/r-swarm.mjs desk 2>&1 | grep -v "^shot"
timeout 150 vhs tui/keys.tape >/dev/null 2>&1; ls -la tui/keys.mp4
# frames -> 30 fps mp4
for d in clips/*/; do n=$(basename $d); ffmpeg -nostdin -loglevel error -y -f concat -safe 0 -i $d/list.txt -vf "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p" -c:v libx264 -crf 16 -preset medium clips/$n.mp4 && echo "$n $(ffprobe -v error -show_entries format=duration -of csv=p=0 clips/$n.mp4)s"; done
# docs GIFs: assets/swarm.gif (swarm at 2x, then the @reviewer room at 3x) and assets/demo.gif (TUI keys)
mkdir -p gif
ffmpeg -nostdin -loglevel error -y -i clips/swarm.mp4 -i clips/room.mp4 -filter_complex "[0]setpts=PTS/2,fps=12,scale=1440:-1:flags=lanczos[a];[1]setpts=PTS/3,fps=12,scale=1440:-1:flags=lanczos[b];[a][b]concat=n=2:v=1,split[x][y];[x]palettegen=max_colors=128:stats_mode=diff[p];[y][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" gif/swarm.gif
ffmpeg -nostdin -loglevel error -y -ss 1.2 -i tui/keys.mp4 -filter_complex "fps=10,scale=1600:-1:flags=lanczos,split[x][y];[x]palettegen=max_colors=64:stats_mode=diff[p];[y][p]paletteuse=dither=none:diff_mode=rectangle" gif/demo.gif
ls -la gif
