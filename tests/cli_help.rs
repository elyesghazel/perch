#![cfg(target_os = "linux")]

use std::path::Path;
use std::process::{Command, Output, Stdio};

const ENV: &str = "cli-help";

/// Runs the real binary against an empty runtime directory: no daemon exists
/// there, so a command that reaches for one fails, and anything that starts one
/// leaves its socket behind for the test to see.
struct Fixture {
    root: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::Builder::new()
            .prefix("perch-cli-help-")
            .tempdir()
            .unwrap();
        std::fs::create_dir(root.path().join("config")).unwrap();
        Self { root }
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
            .env_remove("PERCH_PANE")
            .env_remove("PERCH_PANE_TOKEN")
            .current_dir(root)
            .stdin(Stdio::null());
        cli
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command().args(args).output().unwrap()
    }

    fn started_nothing(&self) -> bool {
        !Path::new(&self.root.path().join("perch")).exists()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        // Only matters if a command wrongly started a daemon in the temp dir.
        let _ = self.command().args(["-L", ENV, "kill-server"]).output();
    }
}

#[test]
fn help_flags_print_usage_and_touch_no_daemon() {
    let fixture = Fixture::new();
    for (command, usage) in [
        ("spawn", "usage: perch spawn"),
        ("notify", "usage: perch notify"),
    ] {
        for flag in ["--help", "-h"] {
            let out = fixture.run(&[command, flag]);
            let stdout = String::from_utf8_lossy(&out.stdout);
            assert!(out.status.success(), "{command} {flag}: {out:?}");
            assert!(stdout.contains(usage), "{command} {flag}: {stdout}");
            assert!(fixture.started_nothing(), "{command} {flag} used a daemon");
        }
    }
}

#[test]
fn an_unknown_option_is_an_error_not_a_task() {
    let fixture = Fixture::new();
    for command in ["spawn", "notify"] {
        let out = fixture.run(&[command, "--bogus"]);
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(!out.status.success(), "{command}: {out:?}");
        assert!(
            stderr.contains("unknown option --bogus"),
            "{command}: {stderr}"
        );
        assert!(
            stderr.contains(&format!("usage: perch {command}")),
            "{stderr}"
        );
        assert!(fixture.started_nothing(), "{command} used a daemon");
    }
}
