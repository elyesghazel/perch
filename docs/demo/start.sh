#!/bin/bash
# Starts the isolated demo daemon: own HOME, config, socket and port 7979.
. /tmp/perch-demo/env.sh
export FAKE_CLAUDE_LOG=/tmp/perch-demo/agent.log OLLAMA_HOST=127.0.0.1:9 DEMO_SPEED=${DEMO_SPEED:-1}
export FAKE_USAGE='{"five_hour":{"utilization":38,"resets_at":"2026-12-05T19:40:00+00:00"},"seven_day":{"utilization":54,"resets_at":"2026-12-09T08:00:00+00:00"}}'
ss -ltn | grep -q ':7979 ' && { echo "port 7979 busy"; exit 1; }
mkdir -p $PERCH_CONFIG_DIR/profiles; cp /tmp/perch-demo/config.toml $PERCH_CONFIG_DIR/config.toml
cp /tmp/perch-demo/reviewer.toml $PERCH_CONFIG_DIR/profiles/ 2>/dev/null && chmod 600 $PERCH_CONFIG_DIR/profiles/*.toml
A=/tmp/perch-demo/agents
cat > /tmp/perch-demo/bin/claude <<S
#!/bin/sh
case "\$1 \$2" in "auth status") echo '{"loggedIn":true,"subscriptionType":"max"}'; exit 0;; esac
[ "\$1" = --version ] && { echo "2.1.0 (Claude Code)"; exit 0; }
exec python3 $A/demo-claude.py "\$@"
S
cat > /tmp/perch-demo/bin/codex <<S
#!/bin/sh
case "\$1 \$2" in "login status") echo "Logged in using ChatGPT"; exit 0;; esac
[ "\$1" = --version ] && { echo "codex-cli 0.80.0"; exit 0; }
exec python3 $A/demo-codex.py "\$@"
S
chmod +x /tmp/perch-demo/bin/claude /tmp/perch-demo/bin/codex
# shell panes: no rc files, so no user@host prompt or window title
printf '#!/bin/bash\nexport PS1="$ "\nexec /bin/bash --norc --noprofile "$@"\n' > /tmp/perch-demo/bin/demo-sh; chmod +x /tmp/perch-demo/bin/demo-sh
export SHELL=/tmp/perch-demo/bin/demo-sh
cd $HOME; setsid perch serve --env server > /tmp/perch-demo/serve.log 2>&1 < /dev/null &
sleep 2; perch -L server ls >/dev/null && echo "daemon up: $(ls $XDG_RUNTIME_DIR/perch/server.sock)"
