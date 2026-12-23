# Contributing to perch

Thanks for helping. Start with the five steps below. The rest of the page has the details.

## Your first pull request

1. **Fork and clone.** Fork the repository on GitHub, clone your fork and make a branch off `main`. If you want to fix something bigger than a small bug, comment on the issue first so we do not build the same thing twice.
2. **Build.** You need Rust (a recent stable toolchain) and Node 22 or newer.

   ```sh
   cd web && npm ci && npm run build && cd ..
   cargo build
   ```

3. **Run a throwaway perch.** Do not test against the perch you use every day. [Start a separate test daemon](#run-a-test-daemon-next-to-your-own) with its own folders and port.
4. **Test.** These are the Rust checks CI runs, plus the formatter. Run them before you push:

   ```sh
   cargo test --locked
   cargo clippy --locked
   cargo fmt --check
   ```

   Touched `web/`? Also run `cd web && npm run typecheck && npm test && npm run build`; CI runs these too. Touched `desktop/`? See [Checks](#checks-before-a-pull-request).
5. **Open the pull request** against `main`. Use a [Conventional Commit](#commits) title, say what changed and how you tested it, and add `Closes #<issue>`. For a UI change, add screenshots in dark and light.

## Pick an issue

- Take an open issue and comment on it before you start, so two people don't build the same thing.
- Issues labelled `good first issue` are small and self-contained.
- One issue per pull request. If a fix grows a second topic, open a second issue.
- Larger changes (a new feature, a protocol change, anything in auth or pairing) need a short plan in the issue first. Wait for an OK before you write the code.

## Layout

| Path | What it is |
|---|---|
| `src/` | The daemon (`perch serve`), the CLI and the terminal client. One Rust crate. |
| `src/server/` | Daemon internals: agents, panes, threads, usage, watchers, schedules. |
| `web/` | The browser, phone and desktop client. React + Vite, embedded into the binary at build time. |
| `web/src/ui/` | The UI kit (tokens, buttons, fields, dialogs). Screens build on it. |
| `desktop/` | The Tauri desktop shell. A separate Cargo workspace. |
| `tests/` | Rust integration tests. |
| `docs/` | User docs and design notes. |

## Build

You need Rust (edition 2024, so a recent stable toolchain) and Node 22 or newer for the web client.

```sh
# web client first, so the binary embeds it (without it you get a placeholder page)
cd web && npm ci && npm run build && cd ..
cargo build
```

The desktop app also needs the WebKitGTK headers (on Debian/Ubuntu: `libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev`):

```sh
cd desktop && cargo build
```

A Rust build is heavy. On a small machine, cap the parallel jobs: `cargo build -j 2`.

## Run a test daemon next to your own

Don't test against the perch you use every day. Point a dev daemon at its own config, state and socket folders and give it a port of its own:

```sh
D=/tmp/perch-dev
mkdir -p $D/config $D/state $D/run && chmod 700 $D/run
cat > $D/config/config.toml <<CFG
default_preset = "shell"

[server]
listen = "127.0.0.1:17878"

[[presets]]
name = "shell"
command = ["/bin/sh"]

# a scripted stand-in for Claude Code: no account, no cost
[[presets]]
name = "fake-agent"
command = ["$PWD/src/server/testdata/fake-claude.py"]
agent = "claude"
permission_mode = "default"
CFG

export PERCH_CONFIG_DIR=$D/config XDG_STATE_HOME=$D/state XDG_RUNTIME_DIR=$D/run
unset PERCH_SOCKET PERCH_PANE PERCH_PANE_TOKEN
./target/debug/perch serve --keep &
./target/debug/perch pair --label dev   # prints a pairing code for http://127.0.0.1:17878
```

Open `http://127.0.0.1:17878` on the same machine, or through a tunnel from a remote server: `ssh -L 17878:127.0.0.1:17878 <server>`. Run every `perch` command for the dev daemon in a shell with those variables set. `perch kill-server` stops it.

After a web change, run `npm run build` in `web/`, then `cargo build` and restart the dev daemon: the client is embedded in the binary.

## Checks before a pull request

CI runs `cargo test --locked` and `cargo clippy --locked` for the main crate, `npm test` and `npm run build` (which typechecks) for `web/`, and the desktop checks for `desktop/`. Please run these and the formatter locally too:

```sh
cargo fmt --check
cargo clippy --locked   # fix every warning in code you touched
cargo test --locked

# if you touched web/
cd web && npm run typecheck && npm test && npm run build

# if you touched desktop/
cd desktop && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked
```

- Add a test for the bug you fix or the behaviour you add. The fake agents in `src/server/testdata/` (`fake-claude.py`, `fake-codex.py`, `fake-acp.py`, `fake-gh.py`) let tests drive an agent without a real account.
- UI changes use the kit in `web/src/ui/`. `web/test/kit-lint.test.ts` fails on raw `<select>`s, classes without a rule, and similar drift.
- For a UI change, attach a screenshot at 1280 px and at 390 px (phone) to the pull request, in dark and light.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/), subject line only, with the issue number:

```
fix(cli): stop spawn from starting a pane on --help (#131)
feat(usage): read every account's usage without an agent (#135)
```

- Types: `feat` `fix` `refactor` `perf` `docs` `style` `test` `build` `ci` `chore` `revert`. The scope is the area you touched.
- Imperative, lowercase, no trailing period, under about 60 characters.
- No body unless it explains a *why* the diff can't show. Don't list files or retell the diff.
- One logical change per commit. If the subject needs "and", split it.
- No `Co-Authored-By`, "Generated with" or other tool trailers in commits or pull request bodies.

## Pull requests

- Fork, branch off `main`, push to your fork, open the pull request against `main`.
- Title follows the commit rules. In the body, say what changed for the user, how you tested it, and `Closes #<issue>`.
- Keep it rebased on `main`. Pull requests are merged with rebase, so history stays linear: no merge commits in your branch.
- Open it as a draft while you're still working on it.

## Things not to commit

perch is public. No tokens, keys, pairing codes, host names, IP addresses or paths from your own machines in code, tests, screenshots or logs. Use `example.com`, `127.0.0.1` and placeholder paths.

## Security issues

Do not open a public issue for a vulnerability. Report it privately: see [SECURITY.md](SECURITY.md).
