# The terminal client, rings and keys

[Back to the README](../README.md)

## Start

```sh
perch            # start with your shell
perch claude     # first workspace runs Claude Code
perch -- htop    # or any command
```

perch runs inside your terminal like tmux does, so on a server you `ssh` in and start it there. A truecolor terminal looks best; 256 and 16 colours work too.

## Rings

A ring goes up when:

- an agent hook reports it. Blue: needs you. Green: finished.
- the program sends a terminal bell or an OSC 9 / 99 / 777 notification
- an agent without hooks goes quiet after you sent it a prompt (`rings.on_idle`)
- a process exits with an error
- anything runs `perch notify "message"` in a pane, e.g. `make test; perch notify --done "tests done"`

`ctrl+b u` (or `alt+u`) jumps to the agent that needs you, `ctrl+b i` lists every ring. A ring clears when you look at the pane.

**Claude Code** panes start with `--settings` pointing at a hooks file perch writes at startup, so rings come from Claude itself (permission prompts, questions, end of turn). Nothing in `~/.claude` is touched. For a `claude` you start by hand in a shell pane, add the output of `perch hooks claude` to `~/.claude/settings.json`; the hook does nothing outside perch.

**Desktop notifications, also over ssh.** perch forwards rings to your terminal as escape sequences (`notify.terminal`), which travel through ssh: `osc9` for Ghostty, iTerm2 and WezTerm, `osc99` for kitty, `osc777` for foot and others. Inside tmux it uses passthrough. With `notify.only_unfocused` enabled, the client suppresses these notifications while you're looking at the pane.

The daemon runs `notify.command` for enabled notification kinds, including when no client is attached, and kills commands that exceed 10 seconds. The command gets `PERCH_TITLE`, `PERCH_MESSAGE`, `PERCH_RING_KIND` (`attention` or `done`), `PERCH_PANE` (pane ID), and `PERCH_WORKSPACE` (workspace name). It also gets `PERCH_NOTICE` (`attention`, `done` or `failed`) and `PERCH_NOTIFY_SOUND` (`1` for sound, `0` for silent). Custom commands choose how to honor the sound preference. Quote the variables when using them in a shell command. For example, set your own ntfy topic in `config.toml`:

```toml
[notify]
# Replace the URL with your own ntfy topic.
command = 'priority=3; if [ "$PERCH_NOTIFY_SOUND" = 0 ]; then priority=2; fi; curl -fsS -H "Priority: $priority" --data-raw "$PERCH_TITLE: $PERCH_MESSAGE" https://ntfy.example.com/your-topic'
```

## Keys

<p align="center">
  <img src="../assets/demo.gif" width="800" alt="The terminal client: jumping to the agent that needs you, the ring inbox, switching workspace, a split, zoom and the sidebar, with every hotkey shown as a caption">
</p>

The screen is one thread and one input, with a narrow column on the left like the web's: what needs you, workspaces, rooms, and watchers at the bottom. `ctrl+k` searches everything (in a terminal pane it goes to the program; use `ctrl+b ctrl+k` there). In an agent pane `/` completes its commands and `@` files and profiles.

The prefix is `ctrl+b`, then:

| key | |
|---|---|
| `ctrl+k` | command palette (also without the prefix) |
| `tab`, `w` | walk the sidebar; `enter` opens, also a watcher's detail |
| `b` | show / hide the sidebar (also `f2`) |
| `o` | new agent prompt |
| `m`, `N` | the agent's permission mode / continue in a new thread |
| `a` | launch a preset (claude, codex, shell, ...) as a workspace or split |
| `c` | new workspace |
| `\|` `-` | split right / down |
| arrows, `hjkl` | move focus (also `alt+arrows` without the prefix) |
| `HJKL` | resize |
| `z` | zoom the pane |
| `x` | close the pane |
| `1`-`9`, `n`, `p` | switch workspace (also `alt+1..9`) |
| `u` | jump to the agent that needs you (also `alt+u`) |
| `i` | ring inbox |
| `r` | rename workspace |
| `[` | scroll back (the wheel works too) |
| `s` | settings |
| `?` | help |
| `q` | quit |

Press the prefix twice to send it to the program in the pane. Recording a demo? `perch --show-keys` captions every hotkey you press, like in the GIF above.

