# isolated perch demo env - source me
for v in $(env | grep -oE '^(PERCH|AMUX|CLAUDE|CODEX|ANTHROPIC|OPENAI)[A-Z_]*'); do unset $v; done
export HOME=/tmp/perch-demo/home
export XDG_CONFIG_HOME=$HOME/.config XDG_STATE_HOME=$HOME/.local/state XDG_DATA_HOME=$HOME/.local/share XDG_CACHE_HOME=$HOME/.cache
export XDG_RUNTIME_DIR=/tmp/perch-demo/run
export PERCH_CONFIG_DIR=$XDG_CONFIG_HOME/perch
export PATH=/tmp/perch-demo/bin:/usr/bin:/bin
export SHELL=/bin/bash TERM=xterm-256color
