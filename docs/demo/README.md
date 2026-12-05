# Demo recording

These scripts record the GIFs and screenshots in the README and `docs/`, and the clips of the promo video. They run an isolated perch daemon with scripted fake agents: no real accounts, no model usage, no personal paths. Everything lives under `/tmp/perch-demo`, with its own `HOME`, `XDG_*` folders, socket and port (`127.0.0.1:7979`), so a perch you already run is not touched.

## What it shows

A demo repository `tidewater` (a small tide forecast app with three commits by a made-up author) and these threads:

- `fix/tide-timezone`: a Claude thread in a worktree fixes a timezone bug, asks to run `npm test`, gets approved from the phone, then the change is committed, pushed and opened as a pull request against a local bare repository with a fake `gh`.
- A `@reviewer` profile checks the commit, asks for a cached formatter, and approves the second round.
- `weekly`: a Codex thread adds an endpoint.
- `swell`: a Claude thread hits its usage limit and continues on Codex.
- Two schedules, one run by hand.
- In a second pass, the `fix/tide-timezone` thread splits a review across three sub-agents.

The fake agents are the test suite's `fake-claude.py` and `fake-codex.py` with scripted scenarios added by `build_demo_agents.py` (`demo_claude_ext.py`, `demo_codex_ext.py`). They really edit the files in the demo repository.

## Set up

On a Linux machine with `python3`, `git`, `node`, `ffmpeg` and Chromium:

```sh
mkdir -p /tmp/perch-demo/{bin,agents,rec/tui,rec/shots}
cp docs/demo/*.sh docs/demo/*.toml /tmp/perch-demo/
cp docs/demo/gh /tmp/perch-demo/agents/
cp ~/.local/bin/perch /tmp/perch-demo/bin/            # the perch build to record
python3 docs/demo/build_demo_agents.py src/server/testdata /tmp/perch-demo/agents
cp docs/demo/drive.mjs docs/demo/rec-all.sh docs/demo/steps/*.mjs /tmp/perch-demo/rec/
cp docs/demo/tui.tape docs/demo/keys.tape /tmp/perch-demo/rec/tui/
cp docs/demo/desk.sh /tmp/perch-demo/rec/
cd /tmp/perch-demo/rec && npm install playwright-core@1.49.1
```

`build_demo_agents.py` writes `demo-claude.py` and `demo-codex.py` into the target folder. `drive.mjs` expects Chromium at `/usr/bin/chromium`. The TUI clip needs [vhs](https://github.com/charmbracelet/vhs) and `ttyd` on the `PATH` of `rec-all.sh` (it looks in `/tmp/perch-demo/rec` first).

## Record

```sh
bash /tmp/perch-demo/rec/rec-all.sh
```

It resets the daemon and the demo repository (`reset.sh`, `seed.sh`), then records each clip with headless Chromium (`drive.mjs` plus one steps file per clip) and finally the TUI with vhs. The desktop clips are captured at 2880x1800 (a 1440x900 layout at zoom 2), the phone clips at 393x852. Output:

- `rec/clips/<name>.mp4`: one clip per step, 30 fps, timed by the screencast's own frame timestamps.
- `rec/shots/*.png`: screenshots taken along the way.
- `rec/tui/tui.mp4`: the terminal client for the promo; `rec/tui/keys.mp4`: the key tour with `--show-keys` captions.
- `rec/gif/swarm.gif` and `rec/gif/demo.gif`: copy them to `assets/` for `docs/agents.md` and `docs/terminal.md`.

`drive.mjs` adds a drawn cursor (desktop) or tap dot (phone), turns spellcheck off and shows the demo `HOME` as `~` in the page. Stop the daemon afterwards with `. /tmp/perch-demo/env.sh; perch -L server kill-server`.

Shell panes in the demo run `demo-sh` (bash without rc files), so no prompt or window title shows a user or host name.

## Desktop app

`desk.sh` opens the real desktop app in a private Xvfb display at 2x scale, pairs it with two environments (`server` and `workstation`, both the demo daemon) and takes the screenshots for `docs/desktop.md` and `docs/server.md` into `rec/shots2/`. Build it first with `cd desktop && cargo build --release` and set `APP` to the binary. Xvfb and xdotool don't have to be installed: on Arch, take `usr/bin/Xvfb` from `xorg-server-xvfb` and `usr/bin/xdotool` plus `usr/lib/libxdo*` from `xdotool` (check the package signatures with `pacman-key --verify`) and unpack them into `/tmp/perch-demo/xvfb`. Nothing reaches your own display.
