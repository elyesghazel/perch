#!/bin/sh
# Container entrypoint: with no arguments, start the daemon; with arguments, run
# them (`docker run IMAGE perch --version`, `docker exec ID perch pair ...`).
set -eu

if [ "$#" -gt 0 ]; then
  exec "$@"
fi

# The socket directory must be private; the container has no login to make it.
mkdir -p -m 700 "$XDG_RUNTIME_DIR"

# First start: listen on the container's own interface so a published port
# reaches it (the opt-in on the last line allows that), and
# name http://localhost:7878 as the URL. Pairing and device tokens stay on;
# publish the port on the host's loopback only (-p 127.0.0.1:7878:7878).
if [ ! -e "$PERCH_CONFIG_DIR/config.toml" ]; then
  cat > "$PERCH_CONFIG_DIR/config.toml" <<'CFG'
[server]
listen = "0.0.0.0:7878"
public_url = "http://localhost:7878"
CFG
fi

# Only this daemon gets the opt-in, and it removes it before it starts a pane.
exec env PERCH_ALLOW_NON_LOOPBACK_LISTEN=1 perch serve --keep
