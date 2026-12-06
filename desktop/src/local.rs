//! Add an environment without editing environments.toml and restart the app
//! so its Tauri capabilities are granted to the saved origins.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::target::{self, Target};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use tauri::Url;

/// The name the local daemon gets in environments.toml.
pub const LOCAL_ENV: &str = "this-computer";
/// The listener `perch serve` opens when config.toml names none.
const DEFAULT_LISTEN: &str = "127.0.0.1:7878";

#[derive(Debug, Default, Deserialize)]
struct Config {
    #[serde(default)]
    server: Server,
}

#[derive(Debug, Default, Deserialize)]
struct Server {
    listen: Option<String>,
}

/// Where the daemon on this computer listens: `[server] listen` of
/// config.toml, else the usual port. Only a loopback address counts.
pub fn local_url(config_dir: &Path) -> Option<Url> {
    let listen = std::fs::read_to_string(config_dir.join("config.toml"))
        .ok()
        .and_then(|text| toml::from_str::<Config>(&text).ok())
        .and_then(|config| config.server.listen)
        .unwrap_or_else(|| DEFAULT_LISTEN.to_owned());
    let listen = listen.trim();
    // `0.0.0.0` or a LAN address is not something this app may open over http.
    if listen.contains('/') || listen.contains('#') || listen.contains('@') {
        return None;
    }
    let url = target::parse_url(&format!("http://{listen}")).ok()?;
    (url.path() == "/" && url.port().is_some()).then_some(url)
}

/// Whether config.toml itself names the listen address.
pub fn configured(config_dir: &Path) -> bool {
    std::fs::read_to_string(config_dir.join("config.toml"))
        .ok()
        .and_then(|text| toml::from_str::<Config>(&text).ok())
        .is_some_and(|config| config.server.listen.is_some())
}

/// Whether the page should look for the local daemon at all: only when there
/// is nothing configured, so it never stands in for an environment.
pub fn offers_local(targets: &[Target]) -> bool {
    targets.is_empty()
}

/// The `perch` next to this app, else the one on `PATH`.
pub fn perch_binary() -> PathBuf {
    let name = if cfg!(windows) { "perch.exe" } else { "perch" };
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(name)))
        .filter(|path| path.is_file())
        .unwrap_or_else(|| PathBuf::from(name))
}

/// Add `name = url` to environments.toml, as its `default` when it is the
/// first. The file is rewritten whole (atomically) and read back the way the
/// app reads it.
pub fn add_environment(config_dir: &Path, name: &str, url: &str) -> Result<()> {
    ensure!(
        name != "local" && name != "default" && target::is_env_name(name),
        "a name is letters, digits, - and _ (and not `local` or `default`)"
    );
    let parsed = target::parse_url(url)?;
    ensure!(
        parsed.fragment().is_none(),
        "leave the pairing code out of the address"
    );
    let path = config_dir.join("environments.toml");
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    let table: toml::Table =
        toml::from_str(&text).with_context(|| format!("parsing {}", path.display()))?;
    ensure!(
        !table.contains_key(name),
        "there is already an environment `{name}`"
    );
    let has_envs = table.values().any(toml::Value::is_table);
    let mut out = String::new();
    if !table.contains_key("default") && !has_envs {
        // Top-level keys go before the first table; there is none yet.
        out.push_str(&format!(
            "default = {}\n",
            toml::Value::String(name.to_owned())
        ));
    }
    out.push_str(&text);
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    let mut address = parsed.clone();
    address.set_fragment(None);
    out.push_str(&format!(
        "\n[{name}]\nurl = {}\n",
        toml::Value::String(address.as_str().trim_end_matches('/').to_owned())
    ));
    let _: toml::Table = toml::from_str(&out).context("the new file would not parse")?;
    std::fs::create_dir_all(config_dir)
        .with_context(|| format!("creating {}", config_dir.display()))?;
    // A symlinked file (dotfiles) is written where it points, with its mode.
    let real = std::fs::canonicalize(&path).unwrap_or(path);
    let dir = real.parent().unwrap_or(config_dir);
    let tmp = dir.join(format!(".environments.toml.{}.tmp", std::process::id()));
    let written = write_new(&tmp, &real, out.as_bytes())
        .and_then(|()| std::fs::rename(&tmp, &real).context("replacing the file"));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written.with_context(|| format!("writing {}", real.display()))
}

/// A new file (never through an existing one or a link), private unless the
/// file it replaces was not.
fn write_new(tmp: &Path, replaces: &Path, bytes: &[u8]) -> Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mode = std::fs::metadata(replaces).map_or(0o600, |m| m.permissions().mode() & 0o777);
        options.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = replaces;
    let mut file = options.open(tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

/// Start this app again (it reads the new file) with `code` for its start
/// environment, then let the caller exit.
pub fn relaunch() -> Result<()> {
    let exe = std::env::current_exe()?;
    // An AppImage runs from a mount that goes away with this process. Its
    // variables are inherited by everything it starts, so only trust them
    // when this very program runs from inside it.
    let appimage = std::env::var_os("APPIMAGE").map(PathBuf::from);
    let appdir = std::env::var_os("APPDIR").map(PathBuf::from);
    let exe = match (appimage, appdir) {
        (Some(image), Some(dir)) if exe.starts_with(&dir) && image.is_file() => image,
        _ => exe,
    };
    Command::new(exe)
        .stdin(Stdio::null())
        .spawn()
        .context("starting the app again")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_local_daemon_is_found_where_perch_serve_listens() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            local_url(dir.path()).unwrap().as_str(),
            "http://127.0.0.1:7878/"
        );
        let write = |text: &str| std::fs::write(dir.path().join("config.toml"), text).unwrap();
        write("[server]\nlisten = \"127.0.0.1:9001\"\n");
        assert_eq!(
            local_url(dir.path()).unwrap().as_str(),
            "http://127.0.0.1:9001/"
        );
        write("[server]\nlisten = \"[::1]:9002\"\n");
        assert_eq!(
            local_url(dir.path()).unwrap().as_str(),
            "http://[::1]:9002/"
        );
        for bad in [
            "0.0.0.0:7878",
            "192.168.1.5:7878",
            "127.0.0.1",
            "127.0.0.1:7878/x",
            "u@127.0.0.1:7878",
            "127.0.0.1:7878#pair=X",
        ] {
            write(&format!("[server]\nlisten = \"{bad}\"\n"));
            assert_eq!(local_url(dir.path()), None, "{bad}");
        }
        // A config the app can't read still means the usual port.
        write("not toml [");
        assert!(local_url(dir.path()).is_some());
    }

    #[test]
    fn only_an_empty_list_looks_for_the_local_daemon() {
        assert!(offers_local(&[]));
        let one = Target {
            name: "vps".into(),
            url: target::parse_url("https://vps.example.net").map_err(|e| e.to_string()),
            default: true,
        };
        assert!(!offers_local(&[one]));
    }

    fn read(dir: &Path) -> String {
        std::fs::read_to_string(dir.join("environments.toml")).unwrap()
    }

    #[test]
    fn the_first_environment_becomes_the_default() {
        let dir = tempfile::tempdir().unwrap();
        add_environment(dir.path(), LOCAL_ENV, "http://127.0.0.1:7878/").unwrap();
        let catalog = target::from_args(&[], dir.path()).unwrap();
        assert_eq!(catalog.targets.len(), 1);
        assert_eq!(catalog.targets[0].name, LOCAL_ENV);
        assert_eq!(catalog.start, Ok(0));
        assert!(read(dir.path()).contains("url = \"http://127.0.0.1:7878\""));
    }

    #[test]
    fn a_remote_is_added_without_touching_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let before = "# mine\ndefault = \"pc\"\n[pc]\nurl = \"http://127.0.0.1:7878\"";
        std::fs::write(dir.path().join("environments.toml"), before).unwrap();
        add_environment(dir.path(), "vps", "wss://vps.example.ts.net").unwrap();
        let text = read(dir.path());
        assert!(text.starts_with(before), "{text}");
        let catalog = target::from_args(&[], dir.path()).unwrap();
        let names: Vec<_> = catalog.targets.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["pc", "vps"]);
        assert_eq!(catalog.start, Ok(0), "the default stays");
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(left.len(), 1, "no temporary file stays behind");
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_file_is_written_where_it_points_and_stays_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let dotfiles = dir.path().join("dotfiles");
        let config = dir.path().join("config");
        std::fs::create_dir_all(&dotfiles).unwrap();
        std::fs::create_dir_all(&config).unwrap();
        let real = dotfiles.join("environments.toml");
        std::fs::write(&real, "").unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o600)).unwrap();
        std::os::unix::fs::symlink(&real, config.join("environments.toml")).unwrap();
        add_environment(&config, "vps", "https://vps.example.net").unwrap();
        let link = config.join("environments.toml");
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
        assert!(std::fs::read_to_string(&real).unwrap().contains("[vps]"));
        assert_eq!(real.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        let fresh = tempfile::tempdir().unwrap();
        add_environment(fresh.path(), "vps", "https://vps.example.net").unwrap();
        let mode = fresh
            .path()
            .join("environments.toml")
            .metadata()
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_bad_entry_is_refused_and_the_file_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        add_environment(dir.path(), "vps", "https://vps.example.net").unwrap();
        let before = read(dir.path());
        for (name, url) in [
            ("vps", "https://other.example.net"),
            ("local", "https://x.example.net"),
            ("a b", "https://x.example.net"),
            ("default", "https://x.example.net"),
            ("lan", "http://192.168.1.5:7878"),
            ("q", "https://x.example.net/?token=1"),
            ("p", "https://x.example.net/#pair=ABCD"),
            ("f", "file:///etc/passwd"),
            ("evil]\nx", "https://x.example.net"),
        ] {
            assert!(add_environment(dir.path(), name, url).is_err(), "{name}");
        }
        assert_eq!(read(dir.path()), before);
    }
}
