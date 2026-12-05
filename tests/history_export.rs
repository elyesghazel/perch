#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

#[path = "../src/protocol_version.rs"]
mod protocol_version;

const _: &str = protocol_version::PROTOCOL_HEADER;

struct Daemon {
    child: Child,
    socket: PathBuf,
}

impl Daemon {
    fn start(binary: &Path, root: &Path, name: &str) -> Self {
        std::fs::create_dir(root).unwrap();
        let child = Command::new(binary)
            .args(["-L", name, "serve", "--local"])
            .env("XDG_RUNTIME_DIR", root)
            .env("XDG_STATE_HOME", root.join("state"))
            .env("PERCH_CONFIG_DIR", root.join("config"))
            .env("SHELL", "/bin/sh")
            .current_dir(root)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let daemon = Self {
            child,
            socket: root.join(format!("perch/{name}.sock")),
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while UnixStream::connect(&daemon.socket).is_err() {
            assert!(Instant::now() < deadline, "daemon failed to start");
            std::thread::sleep(Duration::from_millis(10));
        }
        daemon
    }

    fn request(&self, value: Value) -> Value {
        let mut stream = UnixStream::connect(&self.socket).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        writeln!(stream, "{value}").unwrap();
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        if let Ok(mut stream) = UnixStream::connect(&self.socket) {
            let _ = writeln!(stream, r#"{{"op":"kill_server"}}"#);
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                if matches!(self.child.try_wait(), Ok(Some(_))) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn history_export_appearance_and_notifications_refuse_panes_from_another_environment() {
    // SAFETY: getuid reads this process's uid without memory arguments.
    let runtime = PathBuf::from(format!("/run/user/{}", unsafe { libc::getuid() }));
    let root = if runtime.is_dir() {
        tempfile::Builder::new()
            .prefix("perch-history-test-")
            .tempdir_in(runtime)
    } else {
        tempfile::tempdir()
    }
    .unwrap();
    // Different runtime directories, and a renamed source binary: a shared
    // environment variable, socket directory or executable name is not required.
    let binary = Path::new(env!("CARGO_BIN_EXE_perch"));
    let renamed = root.path().join("renamed-daemon");
    std::fs::copy(binary, &renamed).unwrap();
    let a = Daemon::start(&renamed, &root.path().join("a"), "source");
    let b = Daemon::start(binary, &root.path().join("b"), "target");
    assert_eq!(b.request(json!({"op": "history_export"}))["ok"], true);

    let appearance = json!({"op":"appearance_set", "edit":{"field":"mode", "value":"light"}});
    assert_eq!(b.request(appearance.clone())["ok"], true);
    let notify = json!({"op":"notify_kinds", "needs_you":false});
    assert_eq!(
        b.request(json!({"op":"notify_kinds", "needs_you":true}))["ok"],
        true
    );

    let script = root.path().join("pane.py");
    let result = root.path().join("result");
    let ws = root.path().join("ws.py");
    let ws_result = root.path().join("ws-result");
    let notify_ws_result = root.path().join("notify-ws-result");
    std::fs::write(&ws, include_str!("../src/server/testdata/unix-request.py")).unwrap();
    std::fs::write(
        &script,
        r#"import socket, sys
with open(sys.argv[2], "w") as out:
    for request in [b'{"op":"history_export"}', *(arg.encode() for arg in sys.argv[3:])]:
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(4)
            s.connect(sys.argv[1])
            s.sendall(request + bytes([10]))
            out.write(s.makefile().readline())
    out.write("end\n")
"#,
    )
    .unwrap();
    let quote = |text: &str| format!("'{}'", text.replace('\'', "'\\''"));
    let quote_path = |path: &Path| quote(&path.to_string_lossy());
    let ws_request = json!({"t":"request", "id":1, "req":appearance});
    let notify_ws_request = json!({"t":"request", "id":1, "req":notify});
    let command = format!(
        "python3 -I {} {socket} {} {} {}; python3 -I {} {socket} {} {} {}; python3 -I {} {socket} {} {} {}; exec sleep 15",
        quote_path(&script),
        quote_path(&result),
        quote(&appearance.to_string()),
        quote(&notify.to_string()),
        quote_path(&ws),
        quote_path(&ws_result),
        protocol_version::PROTOCOL_VERSION,
        quote(&ws_request.to_string()),
        quote_path(&ws),
        quote_path(&notify_ws_result),
        protocol_version::PROTOCOL_VERSION,
        quote(&notify_ws_request.to_string()),
        socket = quote_path(&b.socket)
    );
    let spawned = a.request(json!({"op": "spawn", "command": command}));
    assert_eq!(spawned["ok"], true, "{spawned}");
    let deadline = Instant::now() + Duration::from_secs(5);
    let responses = |file: &Path| loop {
        if let Ok(lines) = std::fs::read_to_string(file)
            && lines.ends_with("end\n")
        {
            break lines
                .lines()
                .take_while(|line| *line != "end")
                .map(|line| serde_json::from_str::<Value>(line).unwrap())
                .collect::<Vec<_>>();
        }
        if Instant::now() >= deadline {
            let pane = &spawned["pane"]["id"];
            let output = a.request(json!({"op": "read", "pane": pane}));
            panic!("pane did not receive an answer: {output}");
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    let legacy = responses(&result);
    assert_eq!(legacy.len(), 3);
    let websocket = responses(&ws_result);
    assert_eq!(websocket.len(), 1);
    let notify_ws = responses(&notify_ws_result);
    assert_eq!(notify_ws.len(), 1);
    for response in legacy
        .iter()
        .chain([&websocket[0]["result"]["Ok"], &notify_ws[0]["result"]["Ok"]])
    {
        assert_eq!(response["ok"], false, "{response}");
        assert!(
            response["error"]
                .as_str()
                .unwrap()
                .contains("inside a perch pane"),
            "{response}"
        );
    }
    assert_eq!(
        b.request(json!({"op":"notify_status"}))["kinds"]["needs_you"],
        true
    );
}
