#!/bin/bash
# Seeds the demo daemon and records every clip (headless, own browser profiles).
set -e; cd /tmp/perch-demo/rec; find shots -name '*.png' -delete
bash /tmp/perch-demo/seed.sh
for s in compose:desk approve:phone ship:desk room:desk watch:desk limit:desk overview:desk phone-tour:phone; do
  n=${s%%:*}; k=${s##*:}; echo "== $n ($k)"; HIRES=1 node drive.mjs /tmp/perch-demo/rec/r-$n.mjs $k 2>&1 | grep -v "^shot"
done
# frames -> 30 fps mp4
for d in clips/*/; do n=$(basename $d); ffmpeg -loglevel error -y -f concat -safe 0 -i $d/list.txt -vf "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p" -c:v libx264 -crf 16 -preset medium clips/$n.mp4 && echo "$n $(ffprobe -v error -show_entries format=duration -of csv=p=0 clips/$n.mp4)s"; done
# TUI clip against the same daemon
export PATH=/tmp/perch-demo/rec:$PATH; timeout 120 ./vhs tui/tui.tape >/dev/null 2>&1; ls -la tui/tui.mp4
