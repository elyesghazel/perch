//! `get.sh` against a release made of stand-ins, served from files (#119):
//! what it installs, what `--uninstall` takes away and what it leaves.

#![cfg(target_os = "linux")]

use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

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
        script(
            &cli.join("perch"),
            r#"case "$*" in
                --version) echo perch 9.9.9 ;;
                "-L default remote status") echo "remote access: off" ;;
                "-L default remote on --method local")
                    printf '%s\n' "$*" >> "$HOME/remote"
                    echo "  listen  127.0.0.1:7878" ;;
                *) exit 1 ;;
            esac"#,
        );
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
            &format!(
                "echo \"$@\" >> '{}/ctl'\n[ \"$2\" != cat ]",
                dir.path().display()
            ),
        );
        Self { dir, cli, desktop }
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.dir.path().join(relative)
    }

    fn get(&self, args: &[&str]) -> String {
        let (ok, text) = self.run(args, &[]);
        assert!(ok, "{text}");
        text
    }

    fn sandbox(&self, cmd: &mut Command) {
        std::fs::create_dir_all(self.path("home")).unwrap();
        let path = format!(
            "{}:{}",
            self.path("fake").display(),
            std::env::var("PATH").unwrap()
        );
        cmd.current_dir(env!("CARGO_MANIFEST_DIR"))
            .env("PATH", path)
            .env("HOME", self.path("home"))
            .env("PERCH_ROOT", self.path("root"))
            .env("XDG_CONFIG_HOME", self.path("config"))
            .env("XDG_DATA_HOME", self.path("desktop-data"))
            .env("PERCH_URL", &self.cli)
            .env("PERCH_DESKTOP_URL", &self.desktop)
            .env_remove("PERCH_VERSION")
            .env_remove("PERCH_YES")
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .env_remove("XDG_CURRENT_DESKTOP")
            .env_remove("XDG_SESSION_TYPE");
    }

    fn run(&self, args: &[&str], env: &[(&str, &str)]) -> (bool, String) {
        // With no controlling terminal, regardless of how the test is run.
        let mut cmd = Command::new("setsid");
        self.sandbox(&mut cmd);
        let out = cmd
            .args([
                "--wait",
                "sh",
                "-c",
                r#"cat ./get.sh | sh -s -- "$@""#,
                "sh",
            ])
            .args(args)
            .envs(env.iter().copied())
            .output()
            .unwrap();
        Self::result(out)
    }

    fn tty(&self, installer: &str, answers: &str, env: &[(&str, &str)]) -> String {
        let mut cmd = Command::new("timeout");
        self.sandbox(&mut cmd);
        let mut child = cmd
            .args(["15s", "script", "-qefc", installer, "/dev/null"])
            .env("SHELL", "/bin/sh")
            .envs(env.iter().copied())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(answers.as_bytes())
            .unwrap();
        let (ok, text) = Self::result(child.wait_with_output().unwrap());
        assert!(ok, "{text}");
        text
    }

    fn result(out: Output) -> (bool, String) {
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        (out.status.success(), text)
    }

    /// A `curl` that serves the release by file name and notes each address.
    fn fake_curl(&self) {
        script(
            &self.path("fake/curl"),
            &format!(
                "echo \"$2\" >> '{root}/urls'\ncp \"{root}/release/${{2##*/}}\" \"$4\"",
                root = self.dir.path().display()
            ),
        );
    }

    fn read(&self, relative: &str) -> String {
        std::fs::read_to_string(self.path(relative)).unwrap_or_default()
    }
}

const INSTALLED: [&str; 5] = [
    "root/bin/perch",
    "root/bin/perch-desktop",
    "root/share/applications/io.github.elyesghazel.perch.desktop",
    "root/share/icons/hicolor/scalable/apps/io.github.elyesghazel.perch.svg",
    "root/share/icons/hicolor/192x192/apps/io.github.elyesghazel.perch.png",
];

const UNIT: &str = "config/systemd/user/perch.service";
const MENU: &str = "What would you like to install?";
const CONFIRM: &str = "Proceed with installation?";

fn assert_no_prompt(text: &str) {
    assert!(!text.contains(MENU) && !text.contains(CONFIRM), "{text}");
}

fn assert_installed(machine: &Machine, files: &[&str]) {
    let output = Command::new("find")
        .args([".", "-type", "f"])
        .current_dir(machine.dir.path())
        .output()
        .unwrap();
    assert!(output.status.success());
    let mut actual: Vec<_> = std::str::from_utf8(&output.stdout)
        .unwrap()
        .lines()
        .filter_map(|line| line.strip_prefix("./"))
        .filter(|line| line.starts_with("root/") || line.starts_with("config/"))
        .collect();
    actual.sort_unstable();
    let mut expected = files.to_vec();
    expected.sort_unstable();
    assert_eq!(actual, expected);
}

#[test]
fn each_interactive_choice_lists_and_installs_its_files() {
    for (installer, answers, env, default, files) in [
        (
            "cat ./get.sh | sh",
            "\ny\n",
            &[("XDG_SESSION_TYPE", "wayland")][..],
            1,
            INSTALLED.to_vec(),
        ),
        ("sh ./get.sh", "\ny\n", &[][..], 2, vec![INSTALLED[0]]),
        (
            "cat ./get.sh | sh",
            "3\ny\n",
            &[][..],
            2,
            vec![INSTALLED[0], UNIT],
        ),
    ] {
        let machine = Machine::new(true);
        let text = machine.tty(installer, answers, env);
        let (plan, _) = text.split_once(CONFIRM).expect(&text);
        assert!(plan.contains(MENU), "{text}");
        assert!(
            plan.contains(&format!("Choose an option [{default}]")),
            "{text}"
        );
        for file in INSTALLED.into_iter().chain([UNIT]) {
            assert_eq!(
                plan.contains(&*machine.path(file).to_string_lossy()),
                files.contains(&file),
                "{file}\n{text}"
            );
        }
        assert_installed(&machine, &files);
        if files.contains(&UNIT) {
            assert!(
                plan.contains("127.0.0.1")
                    && plan.contains("tailscale serve")
                    && plan.contains("perch pair"),
                "{text}"
            );
            let unit = machine.read(UNIT);
            assert!(
                unit.contains(&format!(
                    "ExecStart=\"{}\" serve --env default --keep",
                    machine.path(INSTALLED[0]).display()
                )),
                "{unit}"
            );
            assert!(
                unit.contains("UnsetEnvironment=PERCH_ALLOW_NON_LOOPBACK_LISTEN"),
                "{unit}"
            );
            let ctl = machine.read("ctl");
            assert!(ctl.contains("--user daemon-reload"), "{ctl}");
            assert!(
                ctl.contains(&format!(
                    "--user enable --now {}",
                    machine.path(UNIT).display()
                )),
                "{ctl}"
            );
            assert_eq!(
                machine.read("home/remote"),
                "-L default remote on --method local\n"
            );
            let transcript = text
                .replace(&*machine.dir.path().to_string_lossy(), "<temp>")
                .replace('\r', "");
            println!("{transcript}");
        }
        let text = machine.tty("sh ./get.sh --uninstall", "", &[]);
        assert_no_prompt(&text);
        assert_installed(&machine, &[]);
        if files.contains(&UNIT) {
            let ctl = machine.read("ctl");
            assert!(ctl.contains("--user disable perch.service"), "{ctl}");
            assert!(
                !ctl.contains("--user stop") && !ctl.contains("--user restart"),
                "{ctl}"
            );
        }
    }
}

#[test]
fn explicit_modes_and_yes_skip_the_prompts_even_with_a_terminal() {
    for (installer, env, files) in [
        ("sh ./get.sh --desktop", &[][..], INSTALLED.to_vec()),
        ("sh ./get.sh --cli", &[][..], vec![INSTALLED[0]]),
        ("sh ./get.sh --no-desktop", &[][..], vec![INSTALLED[0]]),
        ("sh ./get.sh --server", &[][..], vec![INSTALLED[0], UNIT]),
        ("sh ./get.sh --yes", &[][..], INSTALLED.to_vec()),
        (
            "cat ./get.sh | sh",
            &[("PERCH_YES", "1")][..],
            INSTALLED.to_vec(),
        ),
    ] {
        let machine = Machine::new(true);
        let text = machine.tty(installer, "", env);
        assert_no_prompt(&text);
        assert_installed(&machine, &files);
    }
}

#[test]
fn declining_confirmation_writes_nothing() {
    let machine = Machine::new(true);
    machine.fake_curl();
    let text = machine.tty("cat ./get.sh | sh", "3\nn\n", &[]);
    assert!(
        text.contains(CONFIRM) && text.contains("installation cancelled"),
        "{text}"
    );
    assert!(!machine.path("root").exists());
    assert!(!machine.path("config").exists());
    assert!(!machine.path("ctl").exists());
    assert!(!machine.path("urls").exists());
}

#[test]
fn it_installs_the_command_the_app_and_its_launcher_and_removes_them() {
    let machine = Machine::new(true);
    let text = machine.get(&[]);
    assert_no_prompt(&text);
    assert_installed(&machine, &INSTALLED);
    assert!(text.contains("installed perch 9.9.9"), "{text}");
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
    let ours = format!(
        "# Installed by perch desktop. x\n[Service]\nExecStart=\"{}\" serve\n",
        machine.path(INSTALLED[0]).display()
    );
    std::fs::write(&unit, ours).unwrap();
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
fn removing_a_second_install_leaves_the_first_ones_service_and_data() {
    let machine = Machine::new(true);
    let other = machine.path("home/.local/bin");
    script(&other.join("perch"), "exit 0");
    script(&other.join("perch-desktop"), "exit 0");
    let unit = machine.path("config/systemd/user/perch.service");
    std::fs::create_dir_all(unit.parent().unwrap()).unwrap();
    let theirs = format!(
        "# Installed by perch desktop. x\n[Service]\nExecStart=\"{}\" serve\n",
        other.join("perch").display()
    );
    std::fs::write(&unit, theirs).unwrap();
    let logins = machine.path("desktop-data/io.github.elyesghazel.perch/origins");
    std::fs::create_dir_all(&logins).unwrap();
    machine.get(&["--uninstall"]);
    assert!(unit.exists());
    assert!(logins.exists());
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

#[test]
fn the_command_and_the_app_come_from_the_pinned_release_else_the_latest() {
    let arch = std::env::consts::ARCH;
    let releases = "https://github.com/elyesghazel/perch/releases";
    for (version, base) in [
        ("v0.3.0-rc.1", "download/v0.3.0-rc.1"),
        ("", "latest/download"),
    ] {
        let machine = Machine::new(true);
        machine.fake_curl();
        let (ok, text) = machine.run(
            &[],
            &[
                ("PERCH_VERSION", version),
                ("PERCH_URL", ""),
                ("PERCH_DESKTOP_URL", ""),
            ],
        );
        assert!(ok, "{text}");
        let urls = machine.read("urls");
        let wanted: Vec<String> = ["perch", "perch-desktop"]
            .iter()
            .flat_map(|name| {
                let url = format!("{releases}/{base}/{name}-{arch}-linux.tar.gz");
                [url.clone(), format!("{url}.sha256")]
            })
            .collect();
        assert_eq!(urls.lines().collect::<Vec<_>>(), wanted, "{text}");
        for file in INSTALLED {
            assert!(machine.path(file).is_file(), "{file}\n{text}");
        }
    }
}

#[test]
fn a_pinned_source_build_clones_that_tag_and_a_bad_tag_is_refused() {
    let machine = Machine::new(true);
    for tool in ["git", "cargo"] {
        script(
            &machine.path(&format!("fake/{tool}")),
            &format!(
                "echo \"$@\" >> '{}/{tool}'\nexit 1",
                machine.dir.path().display()
            ),
        );
    }
    let (ok, text) = machine.run(&["--source"], &[("PERCH_VERSION", "v0.3.0")]);
    assert!(!ok, "{text}");
    let git = machine.read("git");
    assert!(git.contains("--branch v0.3.0 https://"), "{git}\n{text}");

    for bad in ["../main", "v1/../../x", "--upload-pack=x", "v1 v2"] {
        let (ok, text) = machine.run(&[], &[("PERCH_VERSION", bad)]);
        assert!(!ok && text.contains("release tag"), "{bad}\n{text}");
        assert!(!machine.path(INSTALLED[0]).exists());
    }
}

#[test]
fn a_tag_with_a_dash_is_released_as_a_pre_release() {
    let workflow = include_str!("../.github/workflows/release.yml");
    let step = workflow
        .split_once("      - name: Release\n")
        .and_then(|(_, step)| step.split_once("        run: |\n"))
        .expect("the release step")
        .1;
    for (tag, pre) in [("v0.3.0-rc.1", true), ("v0.3.0", false)] {
        let dir = tempfile::tempdir().unwrap();
        script(&dir.path().join("gh"), "echo \"$@\" > args");
        let status = Command::new("sh")
            .args(["-ec", step])
            .current_dir(dir.path())
            .env(
                "PATH",
                format!(
                    "{}:{}",
                    dir.path().display(),
                    std::env::var("PATH").unwrap()
                ),
            )
            .env("GITHUB_REF_NAME", tag)
            .env("GITHUB_REPOSITORY", "owner/repo")
            .status()
            .unwrap();
        assert!(status.success());
        let args = std::fs::read_to_string(dir.path().join("args")).unwrap();
        assert!(
            args.starts_with(&format!("release create {tag} ")),
            "{args}"
        );
        assert_eq!(args.contains("--prerelease"), pre, "{args}");
    }
}
