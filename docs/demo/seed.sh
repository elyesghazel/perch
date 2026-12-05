#!/bin/bash
# Seeds the demo daemon with believable threads (not filmed).
. /tmp/perch-demo/env.sh; R=$HOME/src/tidewater; P="perch -L server"
bash /tmp/perch-demo/reset.sh
$P spawn -w -n weekly -p codex-agent --cwd $R "Add a weekly forecast endpoint that groups tides by day." >/dev/null
$P schedule add -n "nightly tests" --daily 02:00 -p claude-agent --cwd $R "Nightly: run the tests and summarise failures" >/dev/null
$P schedule add -n "dependency check" --cron "0 9 * * 1" -p codex-agent --cwd $R "Check for outdated dependencies and open a PR with safe updates" >/dev/null
$P schedule run-now 1 >/dev/null
$P spawn -w -n swell -p claude-agent --cwd $R "Add swell height next to each tide." >/dev/null
sleep 12
$P new --worktree fix/tide-timezone --cwd $R -p claude-agent >/dev/null
sleep 3; $P ls
