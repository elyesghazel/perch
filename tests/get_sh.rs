//! `get.sh` against a release made of stand-ins, served from files (#119):
//! what it installs, what `--uninstall` takes away and what it leaves.

#![cfg(target_os = "linux")]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::Command;

fn script(path: &Path, body: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn sh(dir: &Path, command: &str) {
    let status = Command::new("sh")
        .args(["-ec", command])
        .current_dir(dir)
        .status()
        .unwrap();
    assert!(status.success(), "{command}");
}

/// Pack `<name>-<arch>-linux.tar.gz` with its checksum, as the release job does.
fn pack(dir: &Path, name: &str) -> String {
    let d = format!("{name}-{}-linux", std::env::consts::ARCH);
    sh(
        dir,
        &format!("tar czf {d}.tar.gz {d} && sha256sum {d}.tar.gz > {d}.tar.gz.sha256"),
    );
    format!("file://{}/{d}.tar.gz", dir.display())
}

struct Machine {
    dir: tempfile::TempDir,
    cli: String,
    desktop: String,
}

impl Machine {
    fn new(desktop_starts: bool) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let release = dir.path().join("release");
        let arch = std::env::consts::ARCH;
        let cli = release.join(format!("perch-{arch}-linux"));
        script(&cli.join("perch"), "echo perch 9.9.9");
        let app = release.join(format!("perch-desktop-{arch}-linux"));
        // A desktop app without its system libraries does not start at all.
        let body = if desktop_starts { "exit 0" } else { "exit 127" };
        script(&app.join("perch-desktop"), body);
        std::fs::write(app.join("perch.svg"), "<svg/>").unwrap();
        std::fs::write(app.join("icon-192.png"), "png").unwrap();
        let cli = pack(&release, "perch");
        let desktop = pack(&release, "perch-desktop");
        // The real user manager is never asked anything.
        script(
            &dir.path().join("fake/systemctl"),
            &format!("echo \"$@\" >> '{}/ctl'", dir.path().display()),
        );
        Self { dir, cli, desktop }
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.dir.path().join(relative)
    }

    fn get(&self, args: &[&str]) -> String {
        let path = format!(
            "{}:{}",
            self.path("fake").display(),
            std::env::var("PATH").unwrap()
        );
        let out = Command::new("sh")
            .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("get.sh"))
            .args(args)
            .env("PATH", path)
            .env("HOME", self.path("home"))
            .env("PERCH_ROOT", self.path("root"))
            .env("XDG_CONFIG_HOME", self.path("config"))
            .env("XDG_DATA_HOME", self.path("desktop-data"))
            .env("PERCH_URL", &self.cli)
            .env("PERCH_DESKTOP_URL", &self.desktop)
            .output()
            .unwrap();
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(out.status.success(), "{text}");
        text
    }
}

const INSTALLED: [&str; 5] = [
    "root/bin/perch",
    "root/bin/perch-desktop",
    "root/share/applications/io.github.elyesghazel.perch.desktop",
    "root/share/icons/hicolor/scalable/apps/io.github.elyesghazel.perch.svg",
    "root/share/icons/hicolor/192x192/apps/io.github.elyesghazel.perch.png",
];

#[test]
fn it_installs_the_command_the_app_and_its_launcher_and_removes_them() {
    let machine = Machine::new(true);
    let text = machine.get(&[]);
    assert!(text.contains("installed perch 9.9.9"), "{text}");
    for file in INSTALLED {
        assert!(machine.path(file).is_file(), "{file}\n{text}");
    }
    let entry = std::fs::read_to_string(machine.path(INSTALLED[2])).unwrap();
    let app = machine.path("root/bin/perch-desktop");
    assert!(
        entry.contains(&format!("\nExec=\"{}\"\n", app.display())),
        "{entry}"
    );
    assert!(
        entry.contains("\nIcon=io.github.elyesghazel.perch\n"),
        "{entry}"
    );
    let logins = machine.path("desktop-data/io.github.elyesghazel.perch/origins");
    std::fs::create_dir_all(&logins).unwrap();

    // The unit the app installed goes; the config stays.
    let unit = machine.path("config/systemd/user/perch.service");
    std::fs::create_dir_all(unit.parent().unwrap()).unwrap();
    std::fs::write(&unit, "# Installed by perch desktop. x\n[Unit]\n").unwrap();
    std::fs::create_dir_all(machine.path("config/perch")).unwrap();
    std::fs::write(machine.path("config/perch/config.toml"), "").unwrap();
    machine.get(&["--uninstall"]);
    for file in INSTALLED {
        assert!(!machine.path(file).exists(), "{file}");
    }
    assert!(!unit.exists());
    assert!(!logins.exists());
    assert!(machine.path("config/perch/config.toml").exists());
    let ctl = std::fs::read_to_string(machine.path("ctl")).unwrap();
    assert!(ctl.contains("--user disable perch.service"), "{ctl}");
    assert!(!ctl.contains("stop") && !ctl.contains("--now"), "{ctl}");
}

#[test]
fn a_service_of_your_own_survives_an_uninstall() {
    let machine = Machine::new(true);
    let unit = machine.path("config/systemd/user/perch.service");
    std::fs::create_dir_all(unit.parent().unwrap()).unwrap();
    std::fs::write(&unit, "[Unit]\nDescription=mine\n").unwrap();
    machine.get(&["--uninstall"]);
    assert!(unit.exists());
    assert!(!machine.path("ctl").exists(), "systemctl was not called");
}

#[test]
fn an_app_that_cannot_start_or_is_not_wanted_is_left_out() {
    let machine = Machine::new(false);
    let text = machine.get(&[]);
    assert!(text.contains("WebKitGTK"), "{text}");
    assert!(machine.path(INSTALLED[0]).is_file());
    for file in &INSTALLED[1..] {
        assert!(!machine.path(file).exists(), "{file}");
    }
    let server = Machine::new(true);
    server.get(&["--no-desktop"]);
    assert!(server.path(INSTALLED[0]).is_file());
    assert!(!server.path(INSTALLED[1]).exists());
}

#[test]
fn a_release_without_a_desktop_build_still_installs_perch() {
    let mut machine = Machine::new(true);
    machine.desktop = "file:///nonexistent/perch-desktop.tar.gz".into();
    let text = machine.get(&[]);
    assert!(text.contains("no desktop app"), "{text}");
    assert!(machine.path(INSTALLED[0]).is_file());
    assert!(!machine.path(INSTALLED[1]).exists());
}
