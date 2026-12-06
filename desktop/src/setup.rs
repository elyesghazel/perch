//! The daemon on this computer, set up by the app itself (#119): started (and
//! on a systemd machine installed and enabled) when it isn't running, given a
//! loopback listener, and paired, so a first start needs no
//! terminal.
//!
//! Everything goes through the `perch` CLI, so the daemon's own checks apply:
//! it refuses all of this from inside a pane. Desktop logins are valid only
//! on direct loopback connections owned by the daemon's Linux UID.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use tauri::Url;

use crate::local;
use crate::target::{self, Catalog};

const UNIT: &str = "perch.service";
/// The first line of a unit this app wrote; `get.sh --uninstall` removes only
/// a unit that carries it.
pub const UNIT_MARKER: &str = "# Installed by perch desktop";
const START_TIMEOUT: Duration = Duration::from_secs(10);
/// No `perch` or `systemctl` call may hang the app.
const CALL_TIMEOUT: Duration = Duration::from_secs(20);
/// Directories others can write to: nothing there goes into a unit.
const SHARED: [&str; 3] = ["/tmp", "/var/tmp", "/dev/shm"];
/// Marks that the app has been paired with this computer's daemon before.
const PAIRED: &str = "desktop-paired";
/// What a pane's processes carry; a daemon must not inherit them.
const PANE_VARS: [&str; 8] = [
    "PERCH_SOCKET",
    "PERCH_PANE",
    "PERCH_PANE_TOKEN",
    "PERCH_PARENT",
    "AMUX_SOCKET",
    "AMUX_PANE",
    "AMUX_PANE_TOKEN",
    "AMUX_PARENT",
];

/// Whether the app may set the daemon up by itself at all: Linux, a `perch`
/// to run, and not started from inside a perch pane.
pub fn possible() -> Option<PathBuf> {
    if !cfg!(target_os = "linux") || inside_pane(|name| std::env::var_os(name).is_some()) {
        return None;
    }
    find(&local::perch_binary(), std::env::var_os("PATH").as_deref())
}

fn shared(path: &str) -> bool {
    SHARED.iter().any(|dir| Path::new(path).starts_with(dir))
}

/// `program` without what a pane gave this process: it must never be steered
/// to a pane's daemon.
pub fn command(program: &Path) -> Command {
    let mut command = Command::new(program);
    for name in PANE_VARS {
        command.env_remove(name);
    }
    command
}

/// Run a short-lived command to its end, killing it after [`CALL_TIMEOUT`].
/// Its replies are far smaller than a pipe holds.
pub fn output(command: &mut Command) -> Result<Output> {
    output_within(command, CALL_TIMEOUT)
}

fn output_within(command: &mut Command, limit: Duration) -> Result<Output> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let deadline = Instant::now() + limit;
    while child.try_wait()?.is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            bail!("no answer after {limit:?}");
        }
        thread::sleep(Duration::from_millis(10));
    }
    Ok(child.wait_with_output()?)
}

fn inside_pane(set: impl Fn(&str) -> bool) -> bool {
    ["PERCH_PANE", "AMUX_PANE", "PERCH_SOCKET", "AMUX_SOCKET"]
        .into_iter()
        .any(set)
}

/// `perch` as an absolute path to an existing file: itself, else from `path`.
fn find(perch: &Path, path: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    if perch.is_absolute() {
        return perch.is_file().then(|| perch.to_owned());
    }
    std::env::split_paths(path?)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(perch))
        .find(|file| file.is_file())
}

/// What a start without arguments may set up by itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Auto {
    /// There has never been an environment: set this computer up and add it.
    FirstRun { perch: PathBuf },
    /// The default environment is this computer's daemon: start it if it is
    /// down, pair with it if the app isn't.
    Local { perch: PathBuf },
}

/// Neither for any other default, however local it looks: it has to be the
/// address the daemon here listens on, and either the environment the app made
/// itself or an address config.toml names. A tunnel that happens to sit on the
/// usual port is neither.
pub fn plan(catalog: &Catalog, config_dir: &Path, perch: PathBuf) -> Option<Auto> {
    let file = config_dir.join("environments.toml");
    if matches!(file.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
        return Some(Auto::FirstRun { perch });
    }
    let target = &catalog.targets[*catalog.start.as_ref().ok()?];
    let url = target.url.as_ref().ok()?;
    let ours = target.name == local::LOCAL_ENV || local::configured(config_dir);
    (ours && local::local_url(config_dir).as_ref() == Some(url)).then_some(Auto::Local { perch })
}

/// How a missing daemon gets started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Starter {
    /// A systemd user unit in this directory, controlled by this `systemctl`.
    Systemd { systemctl: PathBuf, units: PathBuf },
    /// `perch serve` on its own, logging into this directory. It lasts until
    /// the machine restarts; the next start of the app brings it back.
    Detached { logs: PathBuf },
}

impl Starter {
    /// systemd where there is a user manager, unless the config directory or
    /// the environment was changed (the unit would not see that).
    pub fn pick() -> Result<Self> {
        let logs = dirs::state_dir()
            .context("there is no state directory for the daemon's log")?
            .join("perch");
        let detached = Self::Detached { logs };
        if ["PERCH_CONFIG_DIR", "PERCH_ENV", "AMUX_ENV"]
            .iter()
            .any(|name| std::env::var_os(name).is_some())
        {
            return Ok(detached);
        }
        let Some(config) = dirs::config_dir() else {
            return Ok(detached);
        };
        let systemctl = PathBuf::from("systemctl");
        if run(command(&systemctl).args(["--user", "show-environment"])).is_err() {
            return Ok(detached);
        }
        Ok(Self::Systemd {
            systemctl,
            units: config.join("systemd/user"),
        })
    }

    fn start(&self, perch: &Path) -> Result<()> {
        match self {
            Self::Systemd { systemctl, units } => {
                let ctl = |args: &[&str]| {
                    run(command(systemctl).arg("--user").args(args))
                        .with_context(|| format!("systemctl --user {}", args.join(" ")))
                };
                // A unit that is already there (the user's own, or one from an
                // earlier start) is only started, never rewritten or enabled.
                if ctl(&["cat", UNIT]).is_ok() {
                    return ctl(&["start", UNIT]);
                }
                let path = std::env::var("PATH").unwrap_or_default();
                let text = unit(perch, &path, dirs::home_dir().as_deref())?;
                write_unit(&units.join(UNIT), &text)?;
                ctl(&["daemon-reload"])?;
                ctl(&["enable", "--now", UNIT])
            }
            Self::Detached { logs } => spawn(perch, logs),
        }
    }
}

fn run(command: &mut Command) -> Result<()> {
    let out = output(command)?;
    ensure!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    Ok(())
}

/// A value that goes into a unit file between double quotes as it is.
fn plain(value: &str) -> bool {
    !value
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '\\' | '$' | '%'))
}

/// The unit for `perch`. Agents are found through `PATH`, and a user manager's
/// own is short, so the one this app was started with goes in, with the usual
/// per-user directory.
fn unit(perch: &Path, path: &str, home: Option<&Path>) -> Result<String> {
    let perch = perch
        .to_str()
        .filter(|p| plain(p) && Path::new(p).is_absolute() && (cfg!(test) || !shared(p)))
        .with_context(|| format!("can't write {} into a unit file", perch.display()))?;
    let mut dirs: Vec<String> = Vec::new();
    let own = home.map(|home| home.join(".local/bin"));
    let own = own.as_deref().and_then(Path::to_str);
    for dir in own
        .into_iter()
        .chain(path.split(':'))
        .chain(["/usr/local/bin", "/usr/bin", "/bin"])
    {
        // An AppImage's own directories vanish with the app.
        if Path::new(dir).is_absolute()
            && plain(dir)
            && !shared(dir)
            && !dirs.iter().any(|d| d == dir)
        {
            dirs.push(dir.to_owned());
        }
    }
    Ok(format!(
        "{UNIT_MARKER}. `get.sh --uninstall` removes it.\n\
         [Unit]\n\
         Description=perch daemon (default environment)\n\n\
         [Service]\n\
         Type=exec\n\
         Environment=\"PATH={}\"\n\
         ExecStart=\"{perch}\" serve --env default --keep\n\
         Restart=on-failure\n\
         KillMode=control-group\n\
         PrivateTmp=no\n\n\
         [Install]\n\
         WantedBy=default.target\n",
        dirs.join(":")
    ))
}

/// A new unit file; whatever is already there stays.
fn write_unit(file: &Path, text: &str) -> Result<()> {
    let dir = file.parent().context("a unit needs a directory")?;
    std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    let mut unit = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file)
        .with_context(|| format!("writing {}", file.display()))?;
    unit.write_all(text.as_bytes())?;
    unit.sync_all()?;
    Ok(())
}

/// What to change in the environment of a daemon that outlives an AppImage:
/// nothing may point into the mount that goes away with the app, where someone
/// else could put files later. `None` removes the variable.
fn unmounted(
    vars: impl Iterator<Item = (String, String)>,
    appdir: Option<&str>,
) -> Vec<(String, Option<String>)> {
    let Some(appdir) = appdir.filter(|dir| dir.len() > 1) else {
        return Vec::new();
    };
    vars.filter_map(|(name, value)| {
        if matches!(name.as_str(), "APPDIR" | "APPIMAGE" | "ARGV0" | "OWD") {
            return Some((name, None));
        }
        if !value.contains(appdir) {
            return None;
        }
        let left: Vec<&str> = value
            .split(':')
            .filter(|part| !part.contains(appdir))
            .collect();
        let left = left.join(":");
        Some((name, (!left.is_empty()).then_some(left)))
    })
    .collect()
}

fn spawn(perch: &Path, logs: &Path) -> Result<()> {
    let mut daemon = command(perch);
    // The environment `perch pair` asks too: PERCH_ENV, else `default`.
    daemon.args(["serve", "--keep"]);
    let vars = std::env::vars_os()
        .filter_map(|(name, value)| Some((name.into_string().ok()?, value.into_string().ok()?)));
    let appdir = std::env::var("APPDIR").ok();
    for (name, value) in unmounted(vars, appdir.as_deref()) {
        match value {
            Some(value) => daemon.env(name, value),
            None => daemon.env_remove(name),
        };
    }
    let mut options = OpenOptions::new();
    options.append(true).create(true);
    let mut dir = std::fs::DirBuilder::new();
    dir.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        use std::os::unix::process::CommandExt;
        dir.mode(0o700);
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
        // A session of its own: closing the app, or Ctrl+C in its terminal,
        // leaves the daemon alone.
        // SAFETY: setsid is async-signal-safe.
        unsafe {
            daemon.pre_exec(|| {
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    dir.create(logs)
        .with_context(|| format!("creating {}", logs.display()))?;
    let log = logs.join("default.log");
    let log = options
        .open(&log)
        .with_context(|| format!("opening {}", log.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(logs, std::fs::Permissions::from_mode(0o700))?;
        log.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    let mut child = daemon
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log)
        .spawn()
        .context("starting perch serve")?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

/// Why `perch pair` gave no code.
#[derive(Debug, PartialEq, Eq)]
enum Missing {
    Daemon,
    /// A daemon a terminal started: it never opens a listener.
    AutoStarted,
    Other,
}

fn missing(error: &str) -> Missing {
    if error.contains("started automatically") || error.contains("started in socket-only mode") {
        Missing::AutoStarted
    } else if error.contains("no local daemon is accepting connections")
        || (error.contains("connecting ")
            && (error.contains("No such file") || error.contains("Connection refused")))
    {
        Missing::Daemon
    } else {
        Missing::Other
    }
}

/// Find the local listener, starting the daemon if allowed. On first setup a
/// foreground daemon without a listener gets a loopback listener of its own.
pub fn prepare(perch: &Path, start: Option<&Starter>) -> Result<Url> {
    let mut reply = listening(perch);
    if let Err(e) = &reply
        && missing(&e.to_string()) == Missing::Daemon
        && let Some(starter) = start
    {
        starter.start(perch)?;
        reply = wait_for(|| listening(perch))?;
    }
    let addr = match reply.map_err(explain)? {
        Some(addr) => addr,
        None => {
            run(command(perch).args(["remote", "on", "--method", "local"]))
                .context("perch remote on")?;
            listening(perch)?.context("the local listener did not start")?
        }
    };
    target::parse_url(&format!("http://{addr}"))
}

/// Where the daemon on this computer listens, as it says itself over its own
/// socket; `None` when it has no listener.
fn listening(perch: &Path) -> Result<Option<String>> {
    let out = output(command(perch).args(["remote", "status"]))?;
    if !out.status.success() {
        bail!("{}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .find_map(|line| line.trim().strip_prefix("listen "))
        .map(|addr| addr.trim().to_owned()))
}

/// Make sure it is this computer's own daemon that holds `url`, before a page
/// there is loaded and sent the app's login: anyone may bind a free loopback
/// port. A daemon that isn't running is started with `start`, but only while
/// `silent` says nothing answers at `url`. A listener that was turned off stays
/// off.
pub fn own(perch: &Path, url: &Url, start: Option<&Starter>, silent: bool) -> Result<()> {
    let mut reply = listening(perch);
    if let Err(e) = &reply
        && missing(&e.to_string()) == Missing::Daemon
        && let Some(starter) = start.filter(|_| silent)
    {
        starter.start(perch)?;
        reply = wait_for(|| listening(perch))?;
    }
    match reply {
        Ok(Some(addr)) => {
            let there = target::parse_url(&format!("http://{addr}"))?;
            ensure!(
                target::same_origin(&there, url),
                "the daemon on this computer listens on {addr}, not at this address"
            );
            Ok(())
        }
        Ok(None) => bail!(
            "the daemon on this computer has no listener there. Turn it on with \
             `perch remote on --method local`"
        ),
        Err(e) => Err(explain(e)),
    }
}

/// Ask again until a daemon that was just started answers.
fn wait_for<T>(mut ask: impl FnMut() -> Result<T>) -> Result<Result<T>> {
    let deadline = Instant::now() + START_TIMEOUT;
    loop {
        let reply = ask();
        match &reply {
            Err(e) if missing(&e.to_string()) == Missing::Daemon => ensure!(
                Instant::now() < deadline,
                "the perch daemon did not start (see `journalctl --user -u {UNIT}` or \
                 ~/.local/state/perch/default.log)"
            ),
            _ => return Ok(reply),
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn explain(error: anyhow::Error) -> anyhow::Error {
    if missing(&error.to_string()) == Missing::AutoStarted {
        return anyhow::anyhow!(
            "perch is already running from a terminal, without a listener. Run \
             `perch kill-server` (it closes its panes), then open perch again"
        );
    }
    error
}

#[derive(Deserialize)]
struct Login {
    device: String,
    token: String,
    listen: String,
}

/// Mint or renew this app's exact device. Retain the ID before using the
/// credential so a revoked first login cannot turn back into a new pairing.
pub fn login(perch: &Path, config_dir: &Path, url: &Url) -> Result<Option<String>> {
    let marker = config_dir.join(PAIRED);
    std::fs::create_dir_all(config_dir)?;
    let guard = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(config_dir.join("desktop-paired.lock"))?;
    guard.lock()?;
    let result = login_locked(perch, &marker, url);
    guard.unlock()?;
    result
}

fn login_locked(perch: &Path, marker: &Path, url: &Url) -> Result<Option<String>> {
    let mut cmd = command(perch);
    let addr = url.socket_addrs(|| None)?;
    let [addr] = addr.as_slice() else {
        bail!("expected one local listener address");
    };
    ensure!(addr.ip().is_loopback(), "expected a loopback listener");
    cmd.arg("desktop-login").arg(addr.to_string());
    let known = match std::fs::read_to_string(marker) {
        Ok(id) => {
            let id = id.trim().to_owned();
            ensure!(opaque(&id, 22), "invalid desktop device ID");
            cmd.arg(&id);
            Some(id)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let out = output(&mut cmd)?;
    ensure!(
        out.status.success(),
        "perch desktop-login failed: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    let reply: serde_json::Value = serde_json::from_slice(&out.stdout)?;
    if reply.get("revoked").and_then(serde_json::Value::as_bool) == Some(true) {
        return Ok(None);
    }
    let login: Login = serde_json::from_value(reply)?;
    let listen = target::parse_url(&login.listen)?;
    ensure!(
        target::same_origin(&listen, url),
        "the local listener changed"
    );
    ensure!(
        opaque(&login.device, 22) && opaque(&login.token, 43),
        "invalid desktop login"
    );
    if let Some(id) = known {
        ensure!(id == login.device, "the local device ID changed");
    } else {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(marker)?;
        file.write_all(login.device.as_bytes())?;
        file.sync_all()?;
    }
    Ok(Some(login.token))
}

fn opaque(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    /// A `perch` whose daemon runs once `$d/up` exists and listens once
    /// `$d/listening` does; every call is logged.
    fn fake_perch(dir: &Path) -> PathBuf {
        script(
            dir,
            "perch",
            &format!(
                "d='{}'\necho \"$@\" >> $d/calls\n\
                 case \"$1\" in\n\
                 serve) touch $d/up; exit 0;;\n\
                 remote) [ \"$2\" != on ] || {{ touch $d/listening; exit 0; }};;\n\
                 esac\n\
                 [ -e $d/auto ] && {{ echo 'this daemon was started automatically' >&2; exit 1; }}\n\
                 [ -e $d/up ] || {{ echo 'perch: connecting /x.sock: No such file or directory' >&2; exit 1; }}\n\
                 if [ -e $d/listening ]; then echo '  listen  127.0.0.1:41234'; fi",
                dir.display()
            ),
        )
    }

    fn calls(dir: &Path) -> Vec<String> {
        std::fs::read_to_string(dir.join("calls"))
            .unwrap_or_default()
            .lines()
            .map(str::to_owned)
            .collect()
    }

    #[test]
    fn a_missing_daemon_is_started_and_given_a_listener() {
        let dir = tempfile::tempdir().unwrap();
        let perch = fake_perch(dir.path());
        let logs = dir.path().join("state/perch");
        let url = prepare(&perch, Some(&Starter::Detached { logs: logs.clone() })).unwrap();
        assert_eq!(url.as_str(), "http://127.0.0.1:41234/");
        let calls = calls(dir.path());
        assert!(calls.iter().any(|c| c == "serve --keep"), "{calls:?}");
        assert!(
            calls.iter().any(|c| c == "remote on --method local"),
            "{calls:?}"
        );
        assert_eq!(logs.metadata().unwrap().permissions().mode() & 0o777, 0o700);
        let log = logs.join("default.log").metadata().unwrap();
        assert_eq!(log.permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn nothing_is_started_unless_asked() {
        let dir = tempfile::tempdir().unwrap();
        let perch = fake_perch(dir.path());
        assert!(prepare(&perch, None).is_err());
        assert_eq!(calls(dir.path()).len(), 1);
    }

    #[test]
    fn a_daemon_from_a_terminal_is_left_alone_and_explained() {
        let dir = tempfile::tempdir().unwrap();
        let perch = fake_perch(dir.path());
        std::fs::write(dir.path().join("auto"), "").unwrap();
        let logs = dir.path().join("logs");
        let e = prepare(&perch, Some(&Starter::Detached { logs }))
            .unwrap_err()
            .to_string();
        assert!(e.contains("perch kill-server"), "{e}");
        assert_eq!(calls(dir.path()).len(), 1, "no start, no remote on");
    }

    #[test]
    fn systemd_installs_and_enables_a_unit_once() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let perch = fake_perch(d);
        // `cat` finds a unit once the file is there; starting it brings the daemon up.
        let systemctl = script(
            d,
            "systemctl",
            &format!(
                "d='{}'\necho \"$@\" >> $d/ctl\n\
                 case \"$2\" in\n\
                 cat) [ -e $d/units/perch.service ];;\n\
                 start|enable) touch $d/up;;\n\
                 esac",
                d.display()
            ),
        );
        let starter = Starter::Systemd {
            systemctl,
            units: d.join("units"),
        };
        prepare(&perch, Some(&starter)).unwrap();
        let ctl = std::fs::read_to_string(d.join("ctl")).unwrap();
        assert_eq!(
            ctl.lines().collect::<Vec<_>>(),
            [
                "--user cat perch.service",
                "--user daemon-reload",
                "--user enable --now perch.service"
            ]
        );
        let written = std::fs::read_to_string(d.join("units/perch.service")).unwrap();
        assert!(written.starts_with(UNIT_MARKER));
        assert!(written.contains(&format!(
            "ExecStart=\"{}\" serve --env default --keep",
            perch.display()
        )));

        // A unit that exists is started as it is.
        std::fs::write(d.join("units/perch.service"), "mine").unwrap();
        std::fs::remove_file(d.join("up")).unwrap();
        std::fs::remove_file(d.join("ctl")).unwrap();
        prepare(&perch, Some(&starter)).unwrap();
        let ctl = std::fs::read_to_string(d.join("ctl")).unwrap();
        assert_eq!(
            ctl.lines().collect::<Vec<_>>(),
            ["--user cat perch.service", "--user start perch.service"]
        );
        assert_eq!(
            std::fs::read_to_string(d.join("units/perch.service")).unwrap(),
            "mine"
        );
    }

    #[test]
    fn a_unit_only_takes_values_it_can_hold() {
        let home = Path::new("/home/a");
        let text = unit(
            Path::new("/home/a/.local/bin/perch"),
            "/opt/x/bin:relative::/bad\"quote:/p%h:/tmp/.mount_x/usr/bin:/usr/bin:/a b/bin",
            Some(home),
        )
        .unwrap();
        assert!(
            text.contains(
                "Environment=\"PATH=/home/a/.local/bin:/opt/x/bin:/usr/bin:/a b/bin:/usr/local/bin:/bin\"\n"
            ),
            "{text}"
        );
        for bad in [
            "/x/\"perch",
            "/x/$HOME/perch",
            "/x/%h/perch",
            "/x\n/perch",
            "perch",
        ] {
            assert!(unit(Path::new(bad), "", Some(home)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn perch_is_found_on_absolute_path_entries_only() {
        let dir = tempfile::tempdir().unwrap();
        let perch = script(dir.path(), "perch", "true");
        let path = std::env::join_paths([Path::new("."), dir.path()]).unwrap();
        assert_eq!(find(Path::new("perch"), Some(&path)), Some(perch.clone()));
        assert_eq!(find(&perch, None), Some(perch));
        assert_eq!(find(Path::new("perch"), Some(".".as_ref())), None);
        assert_eq!(find(&dir.path().join("none"), None), None);
    }

    #[test]
    fn only_a_first_start_or_the_daemon_here_is_set_up() {
        let dir = tempfile::tempdir().unwrap();
        let perch = PathBuf::from("/usr/bin/perch");
        let planned = || {
            let catalog = crate::target::from_args(&[], dir.path()).unwrap();
            plan(&catalog, dir.path(), perch.clone())
        };
        assert_eq!(
            planned(),
            Some(Auto::FirstRun {
                perch: perch.clone()
            })
        );
        let envs = |url: &str| {
            let text = format!("default = \"a\"\n[a]\nurl = \"{url}\"\n");
            std::fs::write(dir.path().join("environments.toml"), text).unwrap();
        };
        envs("http://127.0.0.1:7878");
        assert_eq!(planned(), None, "a tunnel may sit on the usual port");
        std::fs::write(
            dir.path().join("environments.toml"),
            "default = \"this-computer\"\n[this-computer]\nurl = \"http://127.0.0.1:7878\"\n",
        )
        .unwrap();
        assert_eq!(
            planned(),
            Some(Auto::Local {
                perch: perch.clone()
            })
        );
        for other in [
            "https://vps.example.net",
            "http://127.0.0.1:9999",
            "http://localhost:7878",
            "http://127.0.0.1:7878/#pair=ABCD",
        ] {
            envs(other);
            assert_eq!(planned(), None, "{other}");
        }
        std::fs::write(
            dir.path().join("config.toml"),
            "[server]\nlisten = \"127.0.0.1:9999\"\n",
        )
        .unwrap();
        envs("http://127.0.0.1:9999");
        assert!(planned().is_some());
        // A file that is there, even empty, is not a first start.
        std::fs::write(dir.path().join("environments.toml"), "").unwrap();
        assert_eq!(planned(), None);
    }

    #[test]
    fn only_our_own_daemon_at_that_address_is_trusted() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let perch = script(
            d,
            "perch",
            &format!(
                "d='{}'\n[ \"$1\" = serve ] && {{ touch $d/up; exit 0; }}\n\
                 [ -e $d/up ] || {{ echo 'perch: connecting /x.sock: No such file or directory' >&2; exit 1; }}\n\
                 echo 'remote access: off'\n[ -e $d/off ] || echo '  listen  127.0.0.1:41234'",
                d.display()
            ),
        );
        let url = |port: u16| target::parse_url(&format!("http://127.0.0.1:{port}")).unwrap();
        let starter = Starter::Detached {
            logs: d.join("logs"),
        };
        // Something answers there and our daemon is down: nothing is started.
        assert!(own(&perch, &url(41234), Some(&starter), false).is_err());
        assert!(!d.join("up").exists());
        own(&perch, &url(41234), Some(&starter), true).unwrap();
        assert!(own(&perch, &url(9), Some(&starter), false).is_err());
        std::fs::write(d.join("off"), "").unwrap();
        let e = own(&perch, &url(41234), Some(&starter), true).unwrap_err();
        assert!(e.to_string().contains("no listener"), "{e}");
    }

    #[test]
    fn native_login_renews_only_the_recorded_device() {
        let dir = tempfile::tempdir().unwrap();
        let d = dir.path();
        let device = "d".repeat(22);
        let token = "t".repeat(43);
        let url = target::parse_url("http://127.0.0.1:41234").unwrap();
        let reply = serde_json::json!({"device": device, "token": token, "listen": url.as_str()});
        let perch = script(
            d,
            "perch",
            &format!(
                "cd '{}'; echo \"$@\" >> calls; if [ -f revoked ]; then echo '{{\"revoked\":true}}'; else echo '{}'; fi",
                d.display(),
                reply
            ),
        );
        assert_eq!(login(&perch, d, &url).unwrap(), Some(token));
        assert_eq!(std::fs::read_to_string(d.join(PAIRED)).unwrap(), device);
        std::fs::write(d.join("revoked"), "").unwrap();
        assert_eq!(login(&perch, d, &url).unwrap(), None);
        assert_eq!(
            calls(d),
            [
                "desktop-login 127.0.0.1:41234",
                &format!("desktop-login 127.0.0.1:41234 {device}")
            ]
        );
    }

    #[test]
    fn nothing_keeps_pointing_into_an_appimage() {
        let vars = [
            ("PATH", "/tmp/.mount_x/usr/bin:/usr/bin"),
            ("GTK_PATH", "/tmp/.mount_x/usr/lib"),
            ("APPDIR", "/tmp/.mount_x"),
            ("HOME", "/home/a"),
        ]
        .map(|(n, v)| (n.to_owned(), v.to_owned()));
        assert_eq!(
            unmounted(vars.clone().into_iter(), Some("/tmp/.mount_x")),
            [
                ("PATH".to_owned(), Some("/usr/bin".to_owned())),
                ("GTK_PATH".to_owned(), None),
                ("APPDIR".to_owned(), None),
            ]
        );
        assert!(unmounted(vars.into_iter(), None).is_empty());
    }

    #[test]
    fn a_call_that_hangs_is_ended() {
        let mut sleep = Command::new("sleep");
        sleep.arg("30");
        let started = Instant::now();
        assert!(output_within(&mut sleep, Duration::from_millis(100)).is_err());
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_pane_never_sets_anything_up() {
        assert!(inside_pane(|name| name == "PERCH_PANE"));
        assert!(inside_pane(|name| name == "AMUX_PANE"));
        assert!(inside_pane(|name| name == "PERCH_SOCKET"));
        assert!(!inside_pane(|name| name == "PERCH_ENV"));
    }
}
