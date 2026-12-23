# Settings

[Back to the README](../README.md)

Most settings can be changed in the web client or desktop app (Settings) and in the terminal client (`ctrl+b s`, save with `s`). Everything also lives in one file.

## Config

`~/.config/perch/config.toml`. Every key is optional, `perch config default` prints all of them. Most can be changed live in the settings (`ctrl+b s`) and saved with `s`.

```toml
default_preset = "claude"
prefix = "ctrl+a"

[[presets]]
name = "claude"
command = ["claude"]
claude_hooks = true

[[presets]]
name = "review"
command = ["claude", "--model", "opus"]
claude_hooks = true
env = { FOO = "bar" }

[agents]
max_agents = 8
ask_before_spawn = false

[keys.prefix]
split_right = ["v"]
split_down = ["s"]

[keys.direct]
next_attention = ["alt+u", "f12"]
```


## Folder trust

A thread in a folder you have not trusted starts without that folder's project settings (hooks, permission rules, MCP servers) and shows a **Trust folder** banner. `/trust` trusts one folder. To trust every folder instead, turn on **Settings, Agents, Folder trust** or set:

```toml
[agents]
trust_all_folders = false  # true: load project settings from every folder
```

Off by default. On, new agent sessions start with the folder treated as trusted: no banner and no restart, and a cloned repository's hooks and MCP servers run as soon as an agent starts in it. A running session keeps what it started with. Only a full-scope device outside every pane can change it.

## Appearance

Settings > Appearance picks a color mode (system, light, dark) and a theme.
Besides Perch and High contrast there are Catppuccin (Mocha and Latte), Tokyo
Night (Night and Day), Rosé Pine (Main and Dawn), Gruvbox, Solarized, Nord,
Dracula (Dracula and Alucard), One and Carbon (plain near-black grey with faint
lines and a blue button). Nord has no light variant, so it stays dark whatever
the color mode says. The theme is shared by the clients of a daemon and also
colours the terminals and the terminal client.

Code blocks keep their own style (Settings > Appearance > Code style). Pick
"Match app theme" there to have them follow the theme. A theme name a client
does not know yet, for example one from a newer version, reads as Perch.


## Dictation

Every message box in the web client and desktop app has a mic button: hold
`Ctrl+Space` to talk or tap it to toggle, `Esc` cancels; on a phone, press and
hold the mic and slide away to cancel. The text lands in the box and is only
sent when you send it, unless "send after dictation" is on in Settings.

The recording is transcribed on the daemon's host, by default with
`whisper-cli` from [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on
the daemon's `PATH`, using `ggml-<size>.bin` models (`tiny`, `base`, `small`,
`medium`, `large-v3`) that you put in `~/.local/share/perch/whisper/`. perch
downloads neither. The mic shows up for paired full-scope devices only.

```toml
[dictation]
enabled = true
max_seconds = 300                     # at most 600
# models_dir = "/srv/models/whisper"
# Another engine, as an argument list (no shell). It prints the text.
# command = ["/usr/local/bin/transcribe", "{audio}", "--model", "{model}", "--lang", "{language}"]
```

perch keeps the audio in a private runtime folder only while the engine runs
and neither stores nor logs the transcript. What a custom engine does with it
is up to that engine.


## Speech (for Home calls)

A [Home call](home.md) speaks its answers with a text-to-speech engine on the daemon's host. Nothing is installed for you. Point `[speech]` at a [piper](https://github.com/rhasspy/piper) voice model (an absolute path), or give a command that reads plain text on stdin and writes a WAV to `{audio}`:

```toml
[speech]
voice = "/srv/models/piper/en_US-lessac-medium.onnx"
# Another engine, as an argument list (no shell):
# command = ["/usr/local/bin/say-wav", "{audio}"]
```

Without a configured engine the call shows captions only (or uses the browser's own speech output where it has one).


## MCP servers and skills

Settings > MCP and skills lists the MCP servers perch hands to its Claude and Codex agents, and the skills it finds on this machine.

A server is a command (it talks over stdio) or a URL (streamable HTTP). Each agent gets it at its next start: Claude in a private `--mcp-config` file, Codex as `-c mcp_servers.<name>=...` with every secret passed by environment variable name, never on the command line. A folder you have not trusted still loads only these servers, nothing from the folder itself. Profile sessions and watcher runs get none.

```toml
[[mcp]]
name = "notes"
command = ["notes-mcp", "--stdio"]
env = { NOTES_TOKEN = "..." }      # write-only: the settings show the name, never the value
projects = ["/srv/notes"]          # optional: only agents in these folders (and below)
agents = ["claude"]                # optional: claude, codex or both (left out = both)

[[mcp]]
name = "tracker"
url = "https://mcp.tracker.example/v1"
headers = { Authorization = "Bearer ..." }   # only over https or to this machine
disabled = true                    # kept, but no agent gets it

[skills]
hidden = ["changelog"]             # left out of the composer's / menu
```

In the settings:

- **Add server** opens a form. Paste a command line, a URL or a JSON config snippet (an `mcpServers` entry, or an agent's own `mcp add` command) and the fields fill themselves. Env and header values are write-only: once saved they show as "Set, value hidden" and can only be replaced or removed.
- **Agents**: a server goes to Claude and Codex by default. Turn one off and only the other agent's config gets the server.
- **Status**: the daemon tests each server when the page opens (a result stays for 15 minutes, "Checked 2 min ago"), after a save, and on **Test again**. It starts the command (with its env, in its first folder) or requests the URL (with its headers), sends MCP `initialize` and `tools/list`, and stops it again. A card then says *Connected* with the tools it lists, *Sign in* when the URL asks for OAuth, *Failing* with one line on why, or *Off*. Servers that need attention come first.
- **Sign in**: perch does not sign in to a URL server itself. Do it once from an agent, `/mcp` in a Claude thread or `codex mcp login <name>`.
- **Copy as JSON** puts the server in the `mcpServers` form on the clipboard, with secret values left out.

The test runs the same command your agents would run, with the same trust. It still gets at most 10 seconds, the server's whole process group is killed afterwards, it reads at most 4 MiB, and an env or header value that the server prints is cut out of the reason and the tool descriptions.

Skills are the folders with a `SKILL.md` in each Claude preset's `skills` folder (`~/.claude/skills`, or under `CLAUDE_CONFIG_DIR`) and in Codex's (`~/.codex/skills`, or under `CODEX_HOME`). The list shows each one's `description` from the file's front matter and which agent has it. A skill turned off is left out of the composer's / menu; the agent itself still has it.
