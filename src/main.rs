#[cfg(unix)]
mod app;
#[cfg(unix)]
mod appearance;
#[cfg(unix)]
mod auth;
#[cfg(unix)]
mod chat;
#[cfg(unix)]
mod cli;
#[cfg(unix)]
mod compat;
#[cfg(unix)]
mod config;
#[cfg(unix)]
mod environments;
#[cfg(unix)]
mod event;
#[cfg(unix)]
mod ipc;
#[cfg(unix)]
mod keys;
#[cfg(unix)]
mod layout;
#[cfg(unix)]
mod markdown;
#[cfg(unix)]
mod mcp;
#[cfg(unix)]
mod models;
#[cfg(unix)]
mod pairing;
#[cfg(unix)]
mod proto;
#[cfg(unix)]
mod protocol_version;
#[cfg(unix)]
mod reflow;
#[cfg(unix)]
mod server;
#[cfg(unix)]
mod settings;
#[cfg(unix)]
mod theme;
#[cfg(unix)]
mod transfer;
#[cfg(unix)]
mod transport;
#[cfg(unix)]
mod ui;
#[cfg(unix)]
mod view;

#[cfg(unix)]
use std::io::Write;
#[cfg(unix)]
use std::sync::mpsc;
#[cfg(unix)]
use std::time::{Duration, Instant};

#[cfg(unix)]
use anyhow::{Context, Result};
#[cfg(unix)]
use crossterm::event::{
    DisableBracketedPaste, DisableFocusChange, DisableMouseCapture, EnableBracketedPaste,
    EnableFocusChange, EnableMouseCapture, KeyboardEnhancementFlags, PopKeyboardEnhancementFlags,
    PushKeyboardEnhancementFlags,
};
#[cfg(unix)]
use crossterm::execute;
#[cfg(unix)]
use crossterm::terminal::{
    EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode,
};
#[cfg(unix)]
use ratatui::Terminal;
#[cfg(unix)]
use ratatui::backend::CrosstermBackend;
#[cfg(unix)]
use ratatui::layout::Rect;

#[cfg(unix)]
use crate::app::App;
#[cfg(unix)]
use crate::config::Config;
#[cfg(unix)]
use crate::event::AppEvent;
#[cfg(unix)]
use crate::proto::Request;
#[cfg(unix)]
use crate::proto::ServerMsg;

#[cfg(unix)]
const HELP: &str = "\
perch - a terminal multiplexer for coding agents

usage:
  perch [-L ENV] [PRESET]     attach, starting PRESET if the server is empty
  perch -- CMD [ARGS...]      attach, running CMD if the server is empty
  perch serve [--env ENV]     run the daemon in the foreground (opens
                             [server] listen for paired devices if set);
      --keep                 stay up after the last pane closes
  perch -e ENV [PRESET]       attach to a named environment from
  perch connect ENV [PRESET]  ~/.config/perch/environments.toml (default =
                             \"ENV\" there picks one for plain perch)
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
      --done                 green \"finished\" ring instead of attention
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

inside: prefix (ctrl+b) then ? for keys, d to detach, a to launch an agent.
";

#[cfg(not(unix))]
fn main() {
    eprintln!("perch requires Unix");
    std::process::exit(1);
}

/// Milliseconds since the Unix epoch.
#[cfg(unix)]
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(unix)]
fn main() {
    // A reader that closes the pipe early (`perch ls | head`) ends the
    // command quietly, like other tools (#284). The daemon keeps its own
    // handling of closed streams.
    if !std::env::args().skip(1).any(|arg| arg == "serve") {
        let default = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let text = info
                .payload()
                .downcast_ref::<String>()
                .map(String::as_str)
                .or_else(|| info.payload().downcast_ref::<&str>().copied())
                .unwrap_or_default();
            if is_stdout_pipe_panic(text) {
                std::process::exit(0);
            }
            default(info);
        }));
    }
    if let Err(e) = real_main() {
        if quiet_exit(&e, fd_pipe_closed(1)) {
            return;
        }
        eprintln!("perch: {e:#}");
        std::process::exit(1);
    }
}

/// The panic `println!` raises when stdout's reader is gone.
#[cfg(unix)]
fn is_stdout_pipe_panic(message: &str) -> bool {
    message.starts_with("failed printing to stdout") && message.contains("Broken pipe")
}

/// Whether the reader of the pipe behind `fd` is gone. A broken pipe on
/// another stream (the daemon's socket) is a real error and is not this.
#[cfg(unix)]
fn fd_pipe_closed(fd: i32) -> bool {
    let mut poll = libc::pollfd {
        fd,
        events: 0,
        revents: 0,
    };
    // SAFETY: one valid pollfd, zero timeout.
    let ready = unsafe { libc::poll(&mut poll, 1, 0) };
    ready > 0 && poll.revents & libc::POLLERR != 0
}

/// Only stdout's own closed pipe ends a command quietly.
#[cfg(unix)]
fn quiet_exit(error: &anyhow::Error, stdout_closed: bool) -> bool {
    stdout_closed && is_broken_pipe(error)
}

#[cfg(unix)]
fn is_broken_pipe(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|io| io.kind() == std::io::ErrorKind::BrokenPipe)
    })
}

#[cfg(all(unix, test))]
mod pipe_tests {
    use super::*;

    #[test]
    fn a_closed_stdout_pipe_is_recognised() {
        assert!(is_stdout_pipe_panic(
            "failed printing to stdout: Broken pipe (os error 32)"
        ));
        assert!(!is_stdout_pipe_panic("index out of bounds"));
        assert!(!is_stdout_pipe_panic(
            "failed printing to stderr: Broken pipe (os error 32)"
        ));
    }

    #[test]
    fn only_a_pipe_with_a_closed_reader_counts_as_closed() {
        let mut fds = [0i32; 2];
        // SAFETY: fds holds the two descriptors pipe(2) fills in.
        assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
        assert!(!fd_pipe_closed(fds[1]));
        // SAFETY: closing the descriptors this test owns.
        unsafe { libc::close(fds[0]) };
        assert!(fd_pipe_closed(fds[1]));
        unsafe { libc::close(fds[1]) };
    }

    #[test]
    fn a_broken_pipe_from_another_stream_still_errors() {
        let error = anyhow::Error::new(std::io::Error::from(std::io::ErrorKind::BrokenPipe))
            .context("sending to the daemon");
        // Stdout is fine: the socket's broken pipe is a real error (exit 1).
        assert!(!quiet_exit(&error, false));
        assert!(quiet_exit(&error, true));
        assert!(!quiet_exit(&anyhow::anyhow!("other"), true));
    }

    #[test]
    fn a_broken_pipe_error_is_found_in_the_chain() {
        let io = std::io::Error::from(std::io::ErrorKind::BrokenPipe);
        let error = anyhow::Error::new(io).context("writing the list");
        assert!(is_broken_pipe(&error));
        assert!(!is_broken_pipe(&anyhow::anyhow!("other")));
    }
}

#[cfg(unix)]
fn real_main() -> Result<()> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    let mut url = None;
    let mut named = None;
    let mut local = false;
    while let Some(flag @ ("-L" | "--url" | "-e")) = args.first().map(String::as_str) {
        let flag = flag.to_owned();
        anyhow::ensure!(args.len() >= 2, "{flag} needs a value");
        let value = args.remove(1);
        args.remove(0);
        match flag.as_str() {
            "-L" => {
                ipc::select_env(value)?;
                local = true;
            }
            "--url" => url = Some(value),
            _ => named = Some(value),
        }
    }
    if args.first().is_some_and(|arg| arg == "connect") {
        anyhow::ensure!(
            named.is_none() && args.len() >= 2,
            "usage: perch connect ENV [PRESET | -- CMD...]"
        );
        named = Some(args.remove(1));
        args.remove(0);
    }
    anyhow::ensure!(
        [local, url.is_some(), named.is_some()]
            .iter()
            .filter(|set| **set)
            .count()
            <= 1,
        "pick one of -L ENV, -e ENV and --url"
    );
    let attach_only = |sub: &str| -> Result<()> {
        anyhow::ensure!(
            named.is_none() && url.is_none(),
            "-e and --url select where the TUI attaches; '{sub}' talks to the local daemon"
        );
        Ok(())
    };
    let dashdash = args.iter().position(|a| a == "--").unwrap_or(args.len());
    let show_keys = args[..dashdash].iter().any(|a| a == "--show-keys");
    if show_keys {
        let tail = args.split_off(dashdash);
        args.retain(|a| a != "--show-keys");
        args.extend(tail);
    }
    match args.first().map(String::as_str) {
        Some("-h" | "--help" | "help") => {
            print!("{HELP}");
            return Ok(());
        }
        Some("-V" | "--version") => {
            println!("perch {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        Some("serve") => {
            attach_only(args[0].as_str())?;
            let mut rest = args[1..].to_vec();
            let local = rest.iter().any(|arg| arg == "--local");
            // Stay up without panes, whatever `exit_when_empty` says (#119).
            let keep = rest.iter().any(|arg| arg == "--keep");
            rest.retain(|arg| arg != "--local" && arg != "--keep");
            let env = match rest.as_slice() {
                [] => ipc::selected_env()?,
                [flag, env] if flag == "--env" => {
                    ipc::validate_env(env)?;
                    env.clone()
                }
                _ => anyhow::bail!("usage: perch serve [--env ENV] [--keep]"),
            };
            return server::serve(env, local, keep);
        }
        Some("kill-server") => {
            attach_only(args[0].as_str())?;
            let env = match &args[1..] {
                [] => ipc::selected_env()?,
                [flag, env] if flag == "-L" => {
                    ipc::validate_env(env)?;
                    env.clone()
                }
                _ => anyhow::bail!("usage: perch kill-server [-L ENV]"),
            };
            ipc::request_at(&ipc::socket_path(&env), &Request::KillServer)?;
            return Ok(());
        }
        Some("envs") => return environments::list(&args[1..]),
        Some("env") => return environments::list(&args[1..]),
        Some("notify") => return notify_cmd(&args[1..]),
        Some("desktop-login") => {
            attach_only("desktop-login")?;
            return pairing::desktop_login(&args[1..]);
        }
        Some("pair") => {
            attach_only("pair")?;
            return pairing::pair(&args[1..]);
        }
        Some("devices") => {
            attach_only("devices")?;
            return pairing::devices(&args[1..]);
        }
        Some("connector") => {
            attach_only("connector")?;
            return pairing::connector(&args[1..]);
        }
        Some("remote") => {
            attach_only("remote")?;
            return pairing::remote(&args[1..]);
        }
        Some("mcp") => return mcp::serve(&args[1..]),
        Some("mention") => {
            attach_only("mention")?;
            return cli::mention(&args[1..]);
        }
        Some("agents") => {
            attach_only("agents")?;
            return cli::agents(&args[1..]);
        }
        Some("watch") => {
            attach_only("watch")?;
            return cli::watch(&args[1..]);
        }
        Some("schedule") => {
            attach_only("schedule")?;
            return cli::schedule(&args[1..]);
        }
        Some("new") => {
            attach_only("new")?;
            return cli::new_workspace(&args[1..]);
        }
        Some("worktree") => {
            attach_only("worktree")?;
            return cli::worktree(&args[1..]);
        }
        Some("history") => {
            attach_only("history")?;
            return cli::history(&args[1..]);
        }
        Some("search") => {
            attach_only("search")?;
            return cli::search(&args[1..]);
        }
        Some(c @ ("spawn" | "ls" | "list" | "read" | "send" | "wait" | "close")) => {
            attach_only(c)?;
            return cli::run(c, &args[1..]);
        }
        Some(c @ ("upload" | "download")) => {
            // Local unless -e or --url names a paired daemon, never the
            // environments file's default.
            let remote = match (&url, &named) {
                (Some(url), _) => Some((url.clone(), url.clone())),
                (None, Some(name)) => {
                    match environments::Environments::load()?.resolve(Some(name))? {
                        environments::Target::Local => None,
                        environments::Target::Remote { name, url } => Some((name, url)),
                    }
                }
                (None, None) => None,
            };
            return transfer::run(c, &args[1..], remote);
        }
        Some("hooks") => {
            match args.get(1).map(String::as_str) {
                Some("claude") | None => println!(
                    "{}",
                    serde_json::to_string_pretty(&server::claude_hooks_json())?
                ),
                Some(other) => anyhow::bail!("no hooks for '{other}' (only claude)"),
            }
            return Ok(());
        }
        Some("config") => {
            match args.get(1).map(String::as_str) {
                Some("default") => print!("{}", toml::to_string_pretty(&Config::default())?),
                _ => println!("{}", config::config_path().display()),
            }
            return Ok(());
        }
        _ => {}
    }

    let (mut cfg, cfg_warning) = Config::load()?;
    cfg.show_keys |= show_keys;
    let (start_preset, argv) = match args.first().map(String::as_str) {
        Some("--") => {
            anyhow::ensure!(args.len() > 1, "nothing after --");
            ("custom".into(), Some(args[1..].to_vec()))
        }
        Some(preset) => (preset.to_string(), None),
        None => (cfg.default_preset.clone(), None),
    };

    let target = match (url, local) {
        (Some(url), _) => environments::Target::Remote {
            name: url.clone(),
            url,
        },
        (None, true) => environments::Target::Local,
        (None, false) => {
            let listen = if args.is_empty() {
                cfg.server.listen.as_deref()
            } else {
                None
            };
            environments::Environments::load()?.resolve_for_attach(
                named.as_deref(),
                listen,
                pairing::has_saved_token,
            )?
        }
    };
    let (send, messages) = match target {
        environments::Target::Remote { name, url } => {
            // A failed remote connection never changes where we attach.
            let what = if name == url {
                url.clone()
            } else {
                format!("environment '{name}' ({url})")
            };
            let url = transport::RemoteUrl::parse(&url).with_context(|| what.clone())?;
            let token = pairing::load_token(&url.token_key()).with_context(|| {
                format!("{what} is not paired: run perch pair --redeem CODE -e {name}")
            })?;
            let endpoint = transport::Endpoint::Remote { token, url };
            let stream = endpoint
                .connect()
                .with_context(|| format!("cannot reach {what}"))?;
            transport::attach(stream, endpoint)
                .with_context(|| format!("cannot attach to {what}"))?
        }
        environments::Target::Local => {
            let env = ipc::selected_env()?;
            let stream = ipc::connect_or_start(&env)?;
            transport::attach(
                stream.into(),
                transport::Endpoint::local(&env, ipc::socket_path(&env)),
            )?
        }
    };
    let mut app = App::new(cfg, send);
    if let Some(w) = cfg_warning {
        app.flash(w, true);
    }

    let enhanced = setup_terminal(&app.cfg)?;
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        restore_terminal(enhanced);
        prev_hook(info);
    }));

    let result = run(&mut app, messages, &start_preset, argv);
    restore_terminal(enhanced);
    result?;
    match app.disconnect_reason.take() {
        Some(reason) => anyhow::bail!("lost the daemon: {reason}"),
        None => Ok(()),
    }
}

#[cfg(unix)]
fn setup_terminal(cfg: &Config) -> Result<bool> {
    enable_raw_mode()?;
    let mut out = std::io::stdout();
    execute!(
        out,
        EnterAlternateScreen,
        EnableBracketedPaste,
        EnableFocusChange
    )?;
    if cfg.mouse {
        execute!(out, EnableMouseCapture)?;
    }
    let enhanced = cfg.keyboard_enhancement
        && crossterm::terminal::supports_keyboard_enhancement().unwrap_or(false);
    if enhanced {
        execute!(
            out,
            PushKeyboardEnhancementFlags(KeyboardEnhancementFlags::DISAMBIGUATE_ESCAPE_CODES)
        )?;
    }
    Ok(enhanced)
}

#[cfg(unix)]
fn restore_terminal(enhanced: bool) {
    let mut out = std::io::stdout();
    if enhanced {
        let _ = execute!(out, PopKeyboardEnhancementFlags);
    }
    let _ = execute!(
        out,
        DisableMouseCapture,
        DisableBracketedPaste,
        DisableFocusChange,
        LeaveAlternateScreen,
        crossterm::cursor::Show
    );
    let _ = disable_raw_mode();
}

#[cfg(unix)]
fn run(
    app: &mut App,
    messages: mpsc::Receiver<AppEvent>,
    start_preset: &str,
    argv: Option<Vec<String>>,
) -> Result<()> {
    let mut terminal = Terminal::new(CrosstermBackend::new(std::io::stdout()))?;
    terminal.clear()?;

    let size = terminal.size()?;
    app.layout(Rect::new(0, 0, size.width, size.height));
    if app.attach_state(&messages)? {
        let startup_id = app.start_workspace(start_preset, argv);
        loop {
            let event = messages.recv()?;
            if let AppEvent::Server(ServerMsg::Reply { id, result }) = &event
                && *id == startup_id
            {
                if let Err(error) = result {
                    anyhow::bail!("could not start '{start_preset}': {error}");
                }
                app.handle(event);
                break;
            }
            let reconnecting = matches!(&event, AppEvent::ServerReconnecting);
            app.handle(event);
            if reconnecting {
                break;
            }
        }
    }

    let (tx, rx) = mpsc::sync_channel(64);
    let messages_tx = tx.clone();
    std::thread::spawn(move || {
        for event in messages {
            if messages_tx.send(event).is_err() {
                return;
            }
        }
    });
    std::thread::spawn(move || {
        while let Ok(ev) = crossterm::event::read() {
            if tx.send(AppEvent::Input(ev)).is_err() {
                break;
            }
        }
    });

    let mut dirty = true;
    let mut last_draw = Instant::now() - Duration::from_secs(1);
    loop {
        if dirty && last_draw.elapsed() >= Duration::from_millis(12) {
            let size = terminal.size()?;
            app.layout(Rect::new(0, 0, size.width, size.height));
            terminal.draw(|f| app.with_scrollback(|app| ui::draw(f, app)))?;
            last_draw = Instant::now();
            dirty = false;
        }
        if !app.out.is_empty() {
            let out = std::mem::take(&mut app.out);
            let backend = terminal.backend_mut();
            backend.write_all(&out)?;
            backend.flush()?;
        }

        let wait = if dirty {
            Duration::from_millis(12).saturating_sub(last_draw.elapsed())
        } else if app.animating() {
            Duration::from_millis(60)
        } else {
            Duration::from_millis(500)
        };
        match rx.recv_timeout(wait) {
            Ok(ev) => {
                app.handle(ev);
                // Drain the backlog (fast output) before the next frame.
                let deadline = Instant::now() + Duration::from_millis(8);
                while Instant::now() < deadline {
                    match rx.try_recv() {
                        Ok(ev) => app.handle(ev),
                        Err(_) => break,
                    }
                }
                dirty = true;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if app.tick() || app.animating() {
            dirty = true;
        }
        if app.quit {
            break;
        }
    }
    Ok(())
}

#[cfg(unix)]
const NOTIFY_USAGE: &str = "usage: perch notify [OPTS] [--] [MSG]
      --done         green \"finished\" ring instead of attention
      --working      mark the pane busy
      --clear        clear its ring
      --attention    attention ring (the default)
      --hook         read a Claude Code hook payload from stdin
  -h, --help         show this help
Put -- before a message that starts with a dash.";

/// What `perch notify ARGS` asked for.
#[cfg(unix)]
#[derive(Debug, PartialEq)]
enum Notify {
    Help,
    Hook,
    Ring {
        kind: &'static str,
        message: Option<String>,
    },
}

/// A word that starts with a dash and is not an option is an error, so a
/// mistyped flag cannot become the message; `--` ends the options.
#[cfg(unix)]
fn parse_notify(args: &[String]) -> Result<Notify> {
    let mut kind = "attention";
    let mut words = vec![];
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "-h" | "--help" => return Ok(Notify::Help),
            "--hook" => return Ok(Notify::Hook),
            "--done" => kind = "done",
            "--working" => kind = "working",
            "--clear" => kind = "clear",
            "--attention" => kind = "attention",
            "--" => words.extend(it.by_ref().cloned()),
            flag if flag.len() > 1 && flag.starts_with('-') => {
                anyhow::bail!("unknown option {flag}\n{NOTIFY_USAGE}")
            }
            _ => words.push(a.clone()),
        }
    }
    let message = (!words.is_empty()).then(|| words.join(" "));
    Ok(Notify::Ring { kind, message })
}

#[cfg(unix)]
fn notify_cmd(args: &[String]) -> Result<()> {
    let (kind, message) = match parse_notify(args)? {
        Notify::Help => {
            println!("{NOTIFY_USAGE}");
            return Ok(());
        }
        Notify::Hook => return ipc::notify_from_hook(),
        Notify::Ring { kind, message } => (kind, message),
    };
    let pane = ipc::own_pane();
    ipc::send(&ipc::NotifyMsg {
        pane,
        kind: kind.into(),
        title: None,
        message,
        hook: false,
        reply: None,
        token: ipc::own_token(),
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn notify(args: &[&str]) -> Result<Notify> {
        let args: Vec<String> = args.iter().map(ToString::to_string).collect();
        parse_notify(&args)
    }

    fn ring(kind: &'static str, message: Option<&str>) -> Notify {
        Notify::Ring {
            kind,
            message: message.map(str::to_string),
        }
    }

    #[test]
    fn notify_help_rings_nothing() {
        assert_eq!(notify(&["--help"]).unwrap(), Notify::Help);
        assert_eq!(notify(&["-h"]).unwrap(), Notify::Help);
        assert_eq!(notify(&["--done", "-h"]).unwrap(), Notify::Help);
    }

    #[test]
    fn notify_rejects_unknown_options() {
        let error = notify(&["--bogus"]).unwrap_err().to_string();
        assert!(error.contains("unknown option --bogus"), "{error}");
        assert!(error.contains("usage: perch notify"), "{error}");
        assert!(notify(&["tests", "-x"]).is_err());
    }

    #[test]
    fn notify_double_dash_passes_a_message_that_starts_with_a_dash() {
        assert_eq!(
            notify(&["--done", "--", "--help", "ok"]).unwrap(),
            ring("done", Some("--help ok"))
        );
    }

    #[test]
    fn notify_keeps_its_kinds_hook_and_plain_messages() {
        assert_eq!(notify(&[]).unwrap(), ring("attention", None));
        assert_eq!(notify(&["--clear"]).unwrap(), ring("clear", None));
        assert_eq!(
            notify(&["--working", "build", "running"]).unwrap(),
            ring("working", Some("build running"))
        );
        assert_eq!(notify(&["--hook"]).unwrap(), Notify::Hook);
        // A lone dash is a word, not an option.
        assert_eq!(notify(&["-"]).unwrap(), ring("attention", Some("-")));
    }
}
