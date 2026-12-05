#!/bin/bash
# Fresh demo state: stop the demo daemon, drop its threads, rebuild the repo and its fake GitHub remote.
. /tmp/perch-demo/env.sh
perch -L server kill-server 2>/dev/null; sleep 1
rm -f $XDG_STATE_HOME/perch/agents-*.sqlite* $XDG_STATE_HOME/perch/trusted-folders.json /tmp/perch-demo/agent.log*; rm -rf $HOME/src $HOME/.perch-worktrees /tmp/perch-demo/remote
bash /tmp/perch-demo/setup-repo.sh >/dev/null
mkdir -p /tmp/perch-demo/remote && git clone -q --bare $HOME/src/tidewater /tmp/perch-demo/remote/tidewater.git
cd $HOME/src/tidewater
git config --global url."/tmp/perch-demo/remote/tidewater.git".insteadOf "https://github.com/tidewater-demo/tidewater.git"
git config --global user.name "Ari Novak"; git config --global user.email "ari@example.com"; git config --global init.defaultBranch main
git remote add origin https://github.com/tidewater-demo/tidewater.git && git fetch -q origin && git branch -q -u origin/main main
cp /tmp/perch-demo/agents/gh /tmp/perch-demo/bin/gh
mkdir -p $XDG_STATE_HOME/perch; echo "{\"folders\": [\"$HOME/src/tidewater\"]}" > $XDG_STATE_HOME/perch/trusted-folders.json; chmod 600 $XDG_STATE_HOME/perch/trusted-folders.json
bash /tmp/perch-demo/start.sh
