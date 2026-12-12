# CLI and terminal client

[Back to the README](../README.md)

`perch` is both the terminal client and the command line for the daemon. Run it with no arguments to attach (it starts the daemon when none runs). Inside the client, `ctrl+b` then `?` lists the keys: see [the key table](terminal.md#keys) and [rings](terminal.md#rings).

```sh
perch            # start with your shell
perch claude     # first workspace runs Claude Code
perch -- htop    # or any command
```

## Reference

This is `perch --help`.

```text
usage:
  perch [-L ENV] [PRESET]     attach, starting PRESET if the server is empty
  perch -- CMD [ARGS...]      attach, running CMD if the server is empty
  perch serve [--env ENV]     run the daemon in the foreground (opens
                             [server] listen for paired devices if set);
      --keep                 stay up after the last pane closes
  perch -e ENV [PRESET]       attach to a named environment from
  perch connect ENV [PRESET]  ~/.config/perch/environments.toml (default =
                             "ENV" there picks one for plain perch)
  perch envs                  list environments ('local' is the socket)
  perch --url https://HOST [PRESET]
                             attach to a paired daemon over TLS (wss), or
                             ws://127.0.0.1:PORT over loopback TCP
  perch kill-server [-L ENV]  stop the daemon and close its panes
  perch new --worktree BRANCH [--base REF] [--path DIR] [--cwd DIR] [-p PRESET]
                             a workspace in a new git worktree + branch of the
                             repository at --cwd (default: here), next to it
                             in <repo>.worktrees/ unless [worktrees] dir is set
  perch worktree ls           workspaces with a worktree
  perch worktree conflicts    flag worktrees that changed the same paths
                             (fails if any do or one cannot be checked)
  perch worktree close WS [--remove [--force]]
                             close a workspace; --remove also removes its
                             worktree (refused with uncommitted or unpushed
                             work unless --force), the branch always stays
  perch --show-keys ...       caption every hotkey you press (for demos)

agents:
  perch spawn [OPTS] TASK     start an agent in a new pane, prints its id
      -n NAME  -p PRESET  --cwd DIR  -c 'SHELL CMD'  -w (own workspace)
  perch ls [--json]           panes with agent state
  perch wait [IDS] [--any] [--timeout S]
                             block until agents are done or need input
  perch read ID [--reply] [--lines N]
                             an agent's screen, or its last reply
  perch send ID TEXT [--no-enter]
  perch close ID
  perch mention THREAD @PROFILE MESSAGE
                             send a message to a profile in an agent thread
  perch agents purge ID|--all
                             delete an agent pane's stored history (events
                             and screen), or every agent's; from outside perch
  perch watch ls|show|add|edit  list, create or edit watchers (JSON on stdin or from a file)
  perch schedule ls|add|rm|run-now
                             agents started on a cron schedule, with run
                             history (perch schedule for the options)
  perch search [OPTS] WORDS   search every agent's stored history, newest
                             first (prompts, replies, tool calls and output)
      --provider P  --agent ID  --pane N  -w WORKSPACE
      --since WHEN  --until WHEN (YYYY-MM-DD or 30m/12h/7d)
      --limit N  --after CURSOR  --fts (FTS5 syntax)  --json
  perch history export [--since CURSOR|DATE] [--agent ID] --jsonl
                             stream history from the local Unix socket
  perch mcp                   MCP server with these as tools (Claude panes get
                             it automatically)

  perch notify [OPTS] [MSG]   ring the pane this runs in
      --done                 green "finished" ring instead of attention
      --working | --clear    mark the pane busy / clear its ring
      --hook                 read a Claude Code hook payload from stdin
  perch hooks claude          print Claude Code hook settings (paste into
                             ~/.claude/settings.json to ring from any claude)
  perch config [path|default] show the config path or print the defaults

files (into and out of an agent pane's folder; `perch -e ENV upload ...` or
`perch --url URL upload ...` as a paired full-scope device, else the local
daemon; refused from inside a pane):
  perch upload ID FILE [--name NAME] [--into-folder] [--rename | --replace]
                             put FILE into <folder>/.perch-uploads/, or into
                             the folder itself, and print its path there
  perch download ID PATH [-o DEST] [--force]
                             fetch PATH, relative to the agent's folder

devices (needs perch serve and remote access on, or [server] listen):
  perch remote [status]       whether other devices can connect, and how
  perch remote on [--method tailscale|local]
                             start the loopback listener; tailscale (the
                             default) also runs tailscale serve with HTTPS
  perch remote off            undo what perch set up for remote access
  perch pair --label NAME [--scope full|view] [--json]
                             print a single-use pairing code and QR (5 min)
  perch pair --redeem CODE (-e ENV | --url https://HOST) [--label NAME]
                             exchange a code for a device token; with -e
                             the url is read from (or added to) that env
  perch devices ls [--json]   paired devices
  perch devices revoke ID|LABEL
                             revoke a device and drop its connections
  perch connector link|ls|revoke ID|LABEL
                             sign in Claude web or ChatGPT to the remote
                             MCP connector ([connector] in config.toml)
  perch --version
```

## Related

- [Terminal client, rings and keys](terminal.md)
- [Agents, schedules, profiles and watchers](agents.md): `perch spawn`, `perch schedule` and `perch mention` in use
- [History export](history-export.md): `perch history export`
