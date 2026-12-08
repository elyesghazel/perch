#![cfg(target_os = "linux")]

use std::net::{TcpListener, TcpStream};
use std::os::unix::net::UnixStream;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

const ENV: &str = "startup";

struct Fixture {
    root: tempfile::TempDir,
    foreground: Option<Child>,
}

impl Fixture {
    fn new() -> Self {
        let runtime = format!("/run/user/{}", unsafe { libc::getuid() });
        let mut builder = tempfile::Builder::new();
        builder.prefix("perch-startup-");
        let root = if std::path::Path::new(&runtime).is_dir() {
            builder.tempdir_in(runtime)
        } else {
            builder.tempdir()
        }
        .unwrap();
        std::fs::create_dir(root.path().join("config")).unwrap();
        Self {
            root,
            foreground: None,
        }
    }

    fn command(&self) -> Command {
        let root = self.root.path();
        let mut cli = Command::new(env!("CARGO_BIN_EXE_perch"));
        cli.env("XDG_RUNTIME_DIR", root)
            .env("XDG_STATE_HOME", root.join("state"))
            .env("PERCH_CONFIG_DIR", root.join("config"))
            .env("PERCH_ENV", ENV)
            .env_remove("PERCH_SOCKET")
            .env_remove("AMUX_SOCKET")
            .current_dir(root)
            .stdin(Stdio::null());
        cli
    }

    fn socket_ready(&self) -> bool {
        UnixStream::connect(self.root.path().join(format!("perch/{ENV}.sock"))).is_ok()
    }

    fn stop_daemon(&mut self) {
        if self.socket_ready() {
            let _ = self.command().args(["-L", ENV, "kill-server"]).output();
            let deadline = Instant::now() + Duration::from_secs(5);
            while self.socket_ready() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        if let Some(mut child) = self.foreground.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }

    fn write_config(&self, listen: &str, public: &str) {
        std::fs::write(
            self.root.path().join("config/config.toml"),
            format!("[server]\nlisten = '{listen}'\n{public}"),
        )
        .unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop_daemon();
    }
}

#[test]
fn legacy_local_default_starts_the_daemon_and_pairing_explains_the_next_step() {
    let mut setup = Fixture::new();
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    setup.write_config(&port.to_string(), "");
    std::fs::write(
        setup.root.path().join("config/environments.toml"),
        format!("default = 'saved'\n[saved]\nurl = 'http://{port}'\n"),
    )
    .unwrap();

    let pair = || {
        setup
            .command()
            .args(["-L", ENV, "pair", "--label", "browser"])
            .output()
            .unwrap()
    };
    let missing = pair();
    assert!(!missing.status.success());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("Run `perch -L startup serve`"));
    assert!(!setup.socket_ready());

    let explicit = setup.command().args(["-e", "saved"]).output().unwrap();
    assert!(!explicit.status.success());
    assert!(String::from_utf8_lossy(&explicit.stderr).contains("is not paired"));
    assert!(!setup.socket_ready());

    let custom = setup.command().args(["--", "true"]).output().unwrap();
    assert!(String::from_utf8_lossy(&custom.stderr).contains("is not paired"));
    assert!(!setup.socket_ready());

    // An invocation without a TTY exits after attaching, before starting panes.
    let startup = setup.command().output().unwrap();
    assert!(setup.socket_ready(), "{startup:?}");
    assert!(TcpStream::connect(port).is_err());
    let refused = pair();
    let error = String::from_utf8_lossy(&refused.stderr);
    assert!(!refused.status.success());
    assert!(error.contains("perch -L startup kill-server"), "{error}");
    assert!(error.contains("closes any remaining panes"), "{error}");
    assert!(error.contains("perch -L startup serve"), "{error}");

    let collision = setup.command().args(["-L", ENV, "serve"]).output().unwrap();
    assert!(!collision.status.success());
    assert!(String::from_utf8_lossy(&collision.stderr).contains("already running or starting"));
    assert!(setup.socket_ready());
    setup.stop_daemon();
}

#[test]
fn pairing_prints_the_public_link_and_the_actual_local_listener() {
    let mut setup = Fixture::new();
    setup.write_config(
        "127.0.0.1:0",
        "public_url = 'https://perch.example.invalid'\n",
    );
    setup.foreground = Some(
        setup
            .command()
            .args(["-L", ENV, "serve"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while !setup.socket_ready() {
        assert!(Instant::now() < deadline, "daemon failed to start");
        std::thread::sleep(Duration::from_millis(10));
    }
    let pairing = setup
        .command()
        .args(["-L", ENV, "pair", "--label", "browser"])
        .output()
        .unwrap();
    assert!(pairing.status.success(), "{pairing:?}");
    let out = String::from_utf8(pairing.stdout).unwrap();
    let code = out
        .lines()
        .find_map(|line| line.strip_prefix("pairing code for 'browser' (full): "))
        .unwrap();
    assert!(
        out.contains(&format!("open https://perch.example.invalid/#pair={code}")),
        "{out}"
    );
    let local = out
        .lines()
        .find_map(|line| line.strip_prefix("  on this machine: http://"))
        .unwrap()
        .strip_suffix(&format!("/#pair={code}"))
        .unwrap();
    assert!(local.starts_with("127.0.0.1:"));
    TcpStream::connect(local).unwrap();
}

#[test]
fn panes_do_not_inherit_the_non_loopback_opt_in() {
    let mut setup = Fixture::new();
    setup.write_config("127.0.0.1:0", "");
    setup.foreground = Some(
        setup
            .command()
            .args(["-L", ENV, "serve"])
            .env("PERCH_ALLOW_NON_LOOPBACK_LISTEN", "1")
            .env("PERCH_TEST_INHERITED", "yes")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while !setup.socket_ready() {
        assert!(Instant::now() < deadline, "daemon failed to start");
        std::thread::sleep(Duration::from_millis(10));
    }
    // Written under another name first, so the file is whole when it appears.
    let dump = setup.root.path().join("pane-env");
    let command = format!("env > '{0}.part' && mv '{0}.part' '{0}'", dump.display());
    let spawned = setup
        .command()
        .args(["-L", ENV, "spawn", "-c", &command])
        .output()
        .unwrap();
    assert!(spawned.status.success(), "{spawned:?}");
    let deadline = Instant::now() + Duration::from_secs(10);
    while !dump.exists() {
        assert!(Instant::now() < deadline, "the pane wrote no environment");
        std::thread::sleep(Duration::from_millis(10));
    }
    let env = std::fs::read_to_string(&dump).unwrap();
    // The pane does get the daemon's environment, without the opt-in.
    assert!(env.contains("PERCH_TEST_INHERITED=yes"), "{env}");
    assert!(!env.contains("PERCH_ALLOW_NON_LOOPBACK_LISTEN"), "{env}");
}
