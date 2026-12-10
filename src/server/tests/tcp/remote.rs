//! Remote access from Settings (#64), against a fake `tailscale` that keeps
//! its serve config in a file. The real `tailscale` never runs here.

use std::os::unix::fs::PermissionsExt;

use super::*;
use crate::config::RemoteMethod;

const FAKE_TAILSCALE: &str = r#"#!/usr/bin/env python3
import json, os, sys
here = os.path.dirname(os.path.abspath(__file__))
state = os.path.join(here, "serve.json")
args = sys.argv[1:]
with open(os.path.join(here, "tailscale.log"), "a") as log:
    log.write(" ".join(args) + "\n")
def load():
    try:
        with open(state) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}
def save(config):
    # Replaced in one step: a test may read it while this is running.
    with open(state + ".tmp", "w") as f:
        json.dump(config, f)
    os.replace(state + ".tmp", state)
if args == ["status", "--json"]:
    backend = "Running"
    if os.path.exists(os.path.join(here, "logged-out")):
        backend = "NeedsLogin"
    print(json.dumps({"Version": "1.90.0", "BackendState": backend,
                      "Self": {"DNSName": "box.example.ts.net."}}))
elif args == ["serve", "status", "--json"]:
    print(json.dumps(load()))
elif len(args) == 4 and args[:2] == ["serve", "--bg"] and args[2].startswith("--https="):
    port = args[2][len("--https="):]
    config = load()
    config.setdefault("TCP", {})[port] = {"HTTPS": True}
    config.setdefault("Web", {})["box.example.ts.net:" + port] = {
        "Handlers": {"/": {"Proxy": args[3]}}}
    save(config)
    if os.path.exists(os.path.join(here, "serve-fails")):
        sys.stderr.write("fake tailscale: applied, then failed\n")
        sys.exit(1)
elif len(args) == 3 and args[0] == "serve" and args[1].startswith("--https=") and args[2] == "off":
    port = args[1][len("--https="):]
    config = load()
    config.get("TCP", {}).pop(port, None)
    config.get("Web", {}).pop("box.example.ts.net:" + port, None)
    save(config)
else:
    sys.stderr.write("fake tailscale: unknown command\n")
    sys.exit(1)
"#;

/// A `perch serve` daemon (devices on) without a listener, using the fake
/// `tailscale` in its dir. `listen` sets `[server] listen` up front.
fn start(listen: Option<&str>) -> TestDaemon {
    let listen = listen.map(str::to_owned);
    TestDaemon::start_inner(
        move |dir| {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).unwrap();
            let fake = dir.join("tailscale");
            std::fs::write(&fake, FAKE_TAILSCALE).unwrap();
            std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
            let mut cfg = Config::default();
            cfg.server.exit_when_empty = false;
            cfg.server.listen = listen;
            cfg.server.tailscale = Some(fake);
            cfg
        },
        true,
    )
}

fn dir(daemon: &TestDaemon) -> &Path {
    daemon.socket.parent().unwrap()
}

fn log(daemon: &TestDaemon) -> Vec<String> {
    std::fs::read_to_string(dir(daemon).join("tailscale.log"))
        .unwrap_or_default()
        .lines()
        .map(str::to_owned)
        .collect()
}

fn config(daemon: &TestDaemon) -> Config {
    Config::load_from(&dir(daemon).join("config.toml"))
        .unwrap()
        .0
}

fn set(daemon: &TestDaemon, enabled: bool, method: Option<&str>) -> Value {
    let mut req = json!({"op": "remote_set", "enabled": enabled});
    if let Some(method) = method {
        req["method"] = json!(method);
    }
    daemon.legacy(&req.to_string())
}

fn serve_json(daemon: &TestDaemon) -> Value {
    std::fs::read_to_string(dir(daemon).join("serve.json"))
        .map(|text| serde_json::from_str(&text).unwrap())
        .unwrap_or(json!({}))
}

fn proxy(serve: &Value, port: u16) -> Option<&str> {
    serve["Web"][format!("box.example.ts.net:{port}")]["Handlers"]["/"]["Proxy"].as_str()
}

/// Start `perch serve` again in a stopped daemon's dir with its config.toml.
fn start_again(mut daemon: TestDaemon) -> TestDaemon {
    let cfg = Config::load_from(&daemon.socket.with_file_name("config.toml"))
        .unwrap()
        .0;
    daemon.spawn(cfg, true, (None, None));
    daemon
}

fn listening(addr: &str) -> bool {
    try_tcp(addr).is_ok()
}

/// A WebSocket with a device token and extra request headers.
fn attach_with(
    authority: &str,
    host: &str,
    token: &str,
    headers: &[(&str, &str)],
) -> WebSocket<Stream> {
    let mut request = format!("ws://{authority}/").into_client_request().unwrap();
    let map = request.headers_mut();
    map.insert("host", host.parse().unwrap());
    map.insert("authorization", format!("Bearer {token}").parse().unwrap());
    for (name, value) in headers {
        map.insert(
            tungstenite::http::HeaderName::from_bytes(name.as_bytes()).unwrap(),
            value.parse().unwrap(),
        );
    }
    let stream = connect_tcp(authority);
    let (mut socket, _) = tungstenite::client(request, Stream::from(stream)).unwrap();
    socket
        .send(
            transport::encode_client(&ClientMsg::Hello {
                proto: PROTOCOL_VERSION,
                kind: "test".into(),
                name: "test".into(),
                token: None,
            })
            .unwrap(),
        )
        .unwrap();
    assert!(matches!(receive(&mut socket), ServerMsg::Welcome { .. }));
    socket
}

/// Pair over the local socket against a listener whose URL may be https.
fn pair_at(daemon: &TestDaemon, addr: &str, scope: &str) -> String {
    let reply = daemon.legacy(&format!(r#"{{"op":"pair","label":"d","scope":"{scope}"}}"#));
    assert_eq!(reply["ok"], true, "{reply}");
    assert!(reply["qr"]["size"].as_u64().unwrap() >= 21, "{reply}");
    let (status, reply) = redeem(addr, addr, reply["code"].as_str().unwrap());
    assert_eq!(status, 200, "{reply}");
    reply["token"].as_str().unwrap().to_owned()
}

#[test]
fn enabling_tailscale_starts_the_listener_and_serve_and_disabling_undoes_both() {
    let daemon = start(None);
    let status = daemon.legacy(r#"{"op":"remote_status"}"#);
    assert_eq!(status["enabled"], false, "{status}");
    assert_eq!(status["listening"], false);
    assert_eq!(status["can_control"], true);

    let on = set(&daemon, true, Some("tailscale"));
    assert_eq!(on["ok"], true, "{on}");
    assert_eq!(on["enabled"], true);
    assert_eq!(on["method"], "tailscale");
    assert_eq!(on["url"], "https://box.example.ts.net");
    let addr = on["listen"].as_str().unwrap().to_owned();
    assert!(addr.starts_with("127.0.0.1:"), "{addr}");
    assert!(listening(&addr));
    let target = format!("http://{addr}");
    assert_eq!(
        log(&daemon),
        [
            "status --json".to_owned(),
            "serve status --json".to_owned(),
            format!("serve --bg --https=443 {target}"),
        ]
    );
    let cfg = config(&daemon);
    assert_eq!(cfg.server.listen.as_deref(), Some(addr.as_str()));
    assert_eq!(cfg.server.remote, Some(RemoteMethod::Tailscale));
    assert_eq!(
        cfg.server.public_url.as_deref(),
        Some("https://box.example.ts.net")
    );
    // The tailscale name now passes the Host check (401: no token).
    assert_eq!(upgrade(&addr, "/", "box.example.ts.net", ""), 401);

    let off = set(&daemon, false, None);
    assert_eq!(off["ok"], true, "{off}");
    assert_eq!(off["enabled"], false);
    assert_eq!(off["listening"], false);
    assert_eq!(off["still_reachable"], json!([]), "{off}");
    assert_eq!(log(&daemon).last().unwrap(), "serve --https=443 off");
    let serve: Value =
        serde_json::from_str(&std::fs::read_to_string(dir(&daemon).join("serve.json")).unwrap())
            .unwrap();
    assert_eq!(serve, json!({"TCP": {}, "Web": {}}));
    let cfg = config(&daemon);
    assert_eq!(cfg.server.listen, None);
    assert_eq!(cfg.server.public_url, None);
    assert_eq!(cfg.server.remote, None);
    assert!(!dir(&daemon).join("remote-test.json").exists());
    let deadline = Instant::now() + TIMEOUT;
    while listening(&addr) {
        assert!(Instant::now() < deadline, "listener still accepts");
        thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn disabling_leaves_alone_what_perch_did_not_set_up() {
    let daemon = start(Some("127.0.0.1:0"));
    let addr = daemon.legacy(r#"{"op":"remote_status"}"#)["listen"]
        .as_str()
        .unwrap()
        .to_owned();
    let target = format!("http://{addr}");
    // Port 443 serves something else: perch refuses instead of replacing it.
    let other = json!({"TCP": {"443": {"HTTPS": true}},
        "Web": {"box.example.ts.net:443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:9"}}}}});
    std::fs::write(dir(&daemon).join("serve.json"), other.to_string()).unwrap();
    let refused = set(&daemon, true, Some("tailscale"));
    assert_eq!(refused["ok"], false);
    assert!(
        refused["error"]
            .as_str()
            .unwrap()
            .contains("tailscale_https_port"),
        "{refused}"
    );
    assert!(
        !log(&daemon)
            .iter()
            .any(|line| line.starts_with("serve --bg"))
    );

    std::fs::remove_file(dir(&daemon).join("serve.json")).unwrap();
    assert_eq!(set(&daemon, true, Some("tailscale"))["ok"], true);
    assert!(log(&daemon).contains(&format!("serve --bg --https=443 {target}")));
    // The user points port 443 elsewhere meanwhile: turning off keeps it.
    std::fs::write(dir(&daemon).join("serve.json"), other.to_string()).unwrap();
    let off = set(&daemon, false, None);
    assert_eq!(off["ok"], true, "{off}");
    assert!(!log(&daemon).iter().any(|line| line.ends_with("off")));
    // The listener came from config.toml, so it stays, and so does its line.
    assert_eq!(off["listening"], true);
    assert!(listening(&addr));
    assert_eq!(
        config(&daemon).server.listen.as_deref(),
        Some("127.0.0.1:0")
    );
    assert_eq!(config(&daemon).server.public_url, None);

    // Local network only never runs tailscale serve.
    let before = log(&daemon).len();
    let local = set(&daemon, true, Some("loopback"));
    assert_eq!(local["ok"], true, "{local}");
    assert_eq!(local["url"], target);
    assert_eq!(log(&daemon).len(), before);
}

#[test]
fn tailscale_problems_give_a_clear_message_and_change_nothing() {
    let daemon = start(None);
    std::fs::write(dir(&daemon).join("logged-out"), "").unwrap();
    let reply = set(&daemon, true, Some("tailscale"));
    assert!(
        reply["error"].as_str().unwrap().contains("tailscale up"),
        "{reply}"
    );
    let status = daemon.legacy(r#"{"op":"remote_status"}"#);
    assert_eq!(status["listening"], false, "{status}");
    assert!(!dir(&daemon).join("config.toml").exists());

    // A configured binary that isn't there.
    std::fs::write(
        dir(&daemon).join("config.toml"),
        "[server]\ntailscale = \"/nonexistent/tailscale\"\n",
    )
    .unwrap();
    let reply = set(&daemon, true, Some("tailscale"));
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("not an executable file"),
        "{reply}"
    );
}

#[test]
fn the_listener_never_binds_a_non_loopback_address() {
    let daemon = start(None);
    for listen in ["0.0.0.0:0", "[::]:0", "192.168.1.20:7878"] {
        std::fs::write(
            dir(&daemon).join("config.toml"),
            format!("[server]\nlisten = \"{listen}\"\n"),
        )
        .unwrap();
        let reply = set(&daemon, true, Some("loopback"));
        assert_eq!(reply["ok"], false, "{listen}");
        assert!(
            reply["error"].as_str().unwrap().contains("loopback"),
            "{reply}"
        );
        assert_eq!(
            daemon.legacy(r#"{"op":"remote_status"}"#)["listening"],
            false
        );
    }
}

#[cfg(target_os = "linux")]
#[test]
fn desktop_sessions_are_direct_loopback_cookies_for_a_revocable_device() {
    let daemon = start(Some("127.0.0.1:0"));
    let status = daemon.legacy(r#"{"op":"remote_status"}"#);
    let addr = status["listen"].as_str().unwrap();
    let login = |listen: &str, device: Option<&str>| {
        daemon.legacy(&json!({"op":"desktop_login", "listen":listen, "device":device}).to_string())
    };
    assert_eq!(login("127.0.0.1:1", None)["ok"], false);
    let reply = login(addr, None);
    assert_eq!(reply["ok"], true);
    let id = reply["device"].as_str().unwrap();
    let token = reply["token"].as_str().unwrap();
    let cookie = format!("Cookie: perch_token={token}\r\n");
    assert_eq!(upgrade(addr, "/", addr, &cookie), 101);
    assert_eq!(
        upgrade(
            addr,
            "/",
            addr,
            &format!("{cookie}Forwarded: for=127.0.0.1\r\n")
        ),
        401
    );
    assert_eq!(
        upgrade(
            addr,
            "/",
            addr,
            &format!("Authorization: Bearer {token}\r\n")
        ),
        401
    );

    let mut socket = attach_with(addr, addr, &pair_at(&daemon, addr, "full"), &[]);
    let denied = request(
        &mut socket,
        1,
        Request::DesktopLogin {
            listen: addr.parse().unwrap(),
            device: None,
        },
    );
    assert_eq!(denied["ok"], false);

    let renewed = login(addr, Some(id));
    assert_eq!(renewed["device"], id);
    assert_eq!(upgrade(addr, "/", addr, &cookie), 401);
    let reply = daemon.legacy(&json!({"op":"revoke", "device":id}).to_string());
    assert_eq!(reply["ok"], true);
    assert_eq!(login(addr, Some(id))["revoked"], true);
    let cookie = format!(
        "Cookie: perch_token={}\r\n",
        renewed["token"].as_str().unwrap()
    );
    assert_eq!(upgrade(addr, "/", addr, &cookie), 401);
}

#[test]
fn remote_and_view_clients_may_not_change_it_or_pair() {
    let daemon = start(None);
    let on = set(&daemon, true, Some("tailscale"));
    let addr = on["listen"].as_str().unwrap().to_owned();
    let full = pair_at(&daemon, &addr, "full");
    let view = pair_at(&daemon, &addr, "view");
    let change = Request::RemoteSet {
        enabled: false,
        method: None,
        public_url: None,
    };
    let pair = Request::Pair {
        label: None,
        scope: crate::auth::Scope::Full,
    };
    let revoke = Request::Revoke { device: "d".into() };

    // Through a proxy (tailscale serve adds some of these), or by a name
    // other than the loopback listener's: remote.
    let cases: Vec<(&str, Vec<(&str, &str)>)> = vec![
        (&addr, vec![("x-forwarded-for", "100.64.0.2")]),
        (&addr, vec![("x-forwarded-proto", "https")]),
        (&addr, vec![("tailscale-user-login", "someone@example.com")]),
        (&addr, vec![("forwarded", "for=100.64.0.2")]),
        (&addr, vec![("x-real-ip", "100.64.0.2")]),
        (&addr, vec![("via", "1.1 proxy")]),
        (&addr, vec![("cf-connecting-ip", "203.0.113.9")]),
        (&addr, vec![("true-client-ip", "203.0.113.9")]),
        ("box.example.ts.net", vec![]),
    ];
    for (host, headers) in &cases {
        let mut socket = attach_with(&addr, host, &full, headers);
        let status = request(&mut socket, 1, Request::RemoteStatus);
        assert_eq!(status["can_control"], false, "{host} {headers:?}: {status}");
        for req in [change.clone(), pair.clone(), revoke.clone()] {
            let reply = request(&mut socket, 2, req);
            assert_eq!(reply["ok"], false);
            assert!(
                reply["error"]
                    .as_str()
                    .unwrap()
                    .contains("only a client on this machine"),
                "{reply}"
            );
        }
    }
    assert_eq!(
        daemon.legacy(r#"{"op":"devices"}"#)["devices"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    // A View device gets no requests at all.
    let mut socket = attach_with(&addr, &addr, &view, &[]);
    socket
        .send(
            transport::encode_client(&ClientMsg::Request {
                id: 1,
                req: change.clone(),
            })
            .unwrap(),
        )
        .unwrap();
    let refused = loop {
        if let ServerMsg::Reply { id: 1, result } = receive(&mut socket) {
            break result;
        }
    };
    assert!(refused.unwrap_err().contains("view-only"));

    // A program on this machine, straight to the loopback listener: allowed.
    let mut socket = attach_with(&addr, &addr, &full, &[]);
    let status = request(&mut socket, 1, Request::RemoteStatus);
    assert_eq!(status["can_control"], true, "{status}");
    assert!(status["this_device"].is_string());
    assert_eq!(status["devices"].as_array().unwrap().len(), 2);
    let code = request(&mut socket, 2, pair);
    assert_eq!(code["ok"], true, "{code}");
    assert_eq!(config(&daemon).server.remote, Some(RemoteMethod::Tailscale));
}

/// A WebSocket client in Python: upgrade with a device token, then send
/// requests and write each reply as a line.
const PANE_CLIENT: &str = r#"import base64, json, os, socket, struct, sys
addr, token, out = sys.argv[1], sys.argv[2], sys.argv[3]
host, port = addr.rsplit(":", 1)
s = socket.create_connection((host, int(port)), timeout=5)
key = base64.b64encode(os.urandom(16)).decode()
s.sendall(("GET / HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
           "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n"
           "Authorization: Bearer %s\r\n\r\n" % (addr, key, token)).encode())
def read():
    chunk = s.recv(65536)
    if not chunk:
        raise EOFError("daemon closed the WebSocket")
    return chunk
buf = b""
while b"\r\n\r\n" not in buf:
    buf += read()
buf = buf.split(b"\r\n\r\n", 1)[1]
def send(obj):
    data = json.dumps(obj).encode()
    mask = os.urandom(4)
    n = len(data)
    head = bytes([0x81, 0x80 | n]) if n < 126 else bytes([0x81, 0x80 | 126]) + struct.pack(">H", n)
    s.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))
def need(count):
    global buf
    while len(buf) < count:
        buf += read()
def recv():
    global buf
    while True:
        need(2)
        op, n, at = buf[0] & 0x0F, buf[1] & 0x7F, 2
        if n == 126:
            need(4)
            n, at = struct.unpack(">H", buf[2:4])[0], 4
        elif n == 127:
            need(10)
            n, at = struct.unpack(">Q", buf[2:10])[0], 10
        need(at + n)
        payload, buf = buf[at:at + n], buf[at + n:]
        if op == 1:
            return json.loads(payload)
send({"t": "hello", "proto": int(sys.argv[4]), "kind": "test", "name": "pane"})
with open(out, "w") as f:
    for i, req in enumerate([{"op": "remote_set", "enabled": False},
                             {"op": "pair", "label": "agent"},
                             {"op": "remote_status"}]):
        send({"t": "request", "id": i + 1, "req": req})
        while True:
            m = recv()
            if m.get("t") == "reply":
                f.write(json.dumps(m["result"]) + "\n")
                break
    f.write("end\n")
"#;

#[test]
fn panes_may_not_change_it_or_pair_over_the_socket_or_tcp() {
    let daemon = start(None);
    let on = set(&daemon, true, Some("loopback"));
    let addr = on["listen"].as_str().unwrap().to_owned();
    let token = pair_at(&daemon, &addr, "full");
    let dir = dir(&daemon);
    let script = dir.join("client.py");
    let out = dir.join("client.out");
    std::fs::write(&script, PANE_CLIENT).unwrap();
    let legacy = dir.join("legacy.py");
    let legacy_out = dir.join("legacy.out");
    std::fs::write(
        &legacy,
        r#"import socket, sys
socket.setdefaulttimeout(5)
with open(sys.argv[2], "w") as out:
    for line in ['{"op":"remote_set","enabled":false}', '{"op":"remote_status"}',
                 '{"op":"desktop_login","listen":"127.0.0.1:1"}']:
        s = socket.socket(socket.AF_UNIX)
        s.connect(sys.argv[1])
        s.sendall(line.encode() + b"\n")
        out.write(s.makefile().readline())
    out.write("end\n")
"#,
    )
    .unwrap();
    let command = format!(
        "sh -c 'python3 -I \"{}\" \"{addr}\" \"{token}\" \"{}\" {PROTOCOL_VERSION}; \
         python3 -I \"{}\" \"{}\" \"{}\"; exec sleep 30'",
        script.display(),
        out.display(),
        legacy.display(),
        daemon.socket.display(),
        legacy_out.display(),
    );
    daemon.legacy(&json!({"op": "spawn", "command": command}).to_string());
    let read = |path: &Path| {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            if let Ok(text) = std::fs::read_to_string(path)
                && text.ends_with("end\n")
            {
                return text
                    .lines()
                    .filter(|line| *line != "end")
                    .map(|line| serde_json::from_str::<Value>(line).unwrap())
                    .collect::<Vec<_>>();
            }
            assert!(Instant::now() < deadline, "pane did not finish");
            thread::sleep(Duration::from_millis(20));
        }
    };
    let tcp = read(&out);
    for refused in &tcp[..2] {
        let refused = &refused["Ok"];
        assert_eq!(refused["ok"], false, "{refused}");
        assert!(
            refused["error"]
                .as_str()
                .unwrap()
                .contains("inside a perch pane"),
            "{refused}"
        );
    }
    assert_eq!(tcp[2]["Ok"]["can_control"], false, "{}", tcp[2]);
    let local = read(&legacy_out);
    assert_eq!(local[0]["ok"], false);
    assert!(
        local[0]["error"]
            .as_str()
            .unwrap()
            .contains("inside a perch pane"),
        "{}",
        local[0]
    );
    assert_eq!(local[1]["can_control"], false);
    assert_eq!(local[2]["ok"], false);
    assert!(
        local[2]["error"]
            .as_str()
            .unwrap()
            .contains("inside a perch pane")
    );
    // Still on.
    assert_eq!(daemon.legacy(r#"{"op":"remote_status"}"#)["enabled"], true);
}

#[test]
fn only_perch_serve_keeps_devices_and_may_open_tcp() {
    // `perch serve` without `[server] listen` must still be able to turn
    // remote access on; the auto-started daemon never can.
    assert!(crate::server::opens_devices(false));
    assert!(!crate::server::opens_devices(true));
}

#[test]
fn a_serve_that_applies_and_then_fails_is_still_turned_off() {
    let daemon = start(None);
    std::fs::write(dir(&daemon).join("serve-fails"), "").unwrap();
    let reply = set(&daemon, true, Some("tailscale"));
    assert_eq!(reply["ok"], false, "{reply}");
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("applied, then failed"),
        "{reply}"
    );
    // tailscale did apply it, so perch keeps a record of it, and of nothing
    // it never wrote to config.toml.
    let target = proxy(&serve_json(&daemon), 443).unwrap().to_owned();
    let record: Value = serde_json::from_str(
        &std::fs::read_to_string(dir(&daemon).join("remote-test.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(record["serve"]["target"], target, "{record}");
    assert_eq!(record["listen"], Value::Null, "{record}");
    assert_eq!(record["public_url"], Value::Null, "{record}");
    assert!(!dir(&daemon).join("config.toml").exists());
    assert_eq!(
        daemon.legacy(r#"{"op":"remote_status"}"#)["listening"],
        false
    );

    std::fs::remove_file(dir(&daemon).join("serve-fails")).unwrap();
    let off = set(&daemon, false, None);
    assert_eq!(off["ok"], true, "{off}");
    assert_eq!(log(&daemon).last().unwrap(), "serve --https=443 off");
    assert_eq!(proxy(&serve_json(&daemon), 443), None);
    assert!(!dir(&daemon).join("remote-test.json").exists());
}

#[test]
fn serve_is_off_while_the_daemon_is_down_and_back_after_a_restart() {
    let daemon = start(None);
    let on = set(&daemon, true, Some("tailscale"));
    assert_eq!(on["ok"], true, "{on}");
    let addr = on["listen"].as_str().unwrap().to_owned();
    let target = format!("http://{addr}");
    assert_eq!(proxy(&serve_json(&daemon), 443), Some(target.as_str()));

    let mut daemon = daemon;
    daemon.stop().unwrap();
    // Between the stop and the next start nothing points at the port.
    assert_eq!(proxy(&serve_json(&daemon), 443), None);
    assert!(log(&daemon).contains(&"serve --https=443 off".to_owned()));
    let daemon = start_again(daemon);
    let deadline = Instant::now() + TIMEOUT;
    while proxy(&serve_json(&daemon), 443) != Some(target.as_str()) {
        assert!(Instant::now() < deadline, "serve not turned back on");
        thread::sleep(Duration::from_millis(20));
    }
    let status = daemon.legacy(r#"{"op":"remote_status"}"#);
    assert_eq!(status["enabled"], true, "{status}");
    assert_eq!(status["listen"], addr.as_str());

    let off = set(&daemon, false, None);
    assert_eq!(off["ok"], true, "{off}");
    assert_eq!(proxy(&serve_json(&daemon), 443), None);
    assert_eq!(config(&daemon).server.listen, None);
}

#[test]
fn a_paired_device_survives_a_daemon_restart_and_unknown_tokens_stay_refused() {
    let daemon = start(None);
    let on = set(&daemon, true, Some("tailscale"));
    assert_eq!(on["ok"], true, "{on}");
    let addr = on["listen"].as_str().unwrap().to_owned();
    let revoked = pair_at(&daemon, &addr, "full");
    let id = daemon.legacy(r#"{"op":"devices"}"#)["devices"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let reply = daemon.legacy(&json!({"op":"revoke", "device":id}).to_string());
    assert_eq!(reply["ok"], true, "{reply}");
    let token = pair_at(&daemon, &addr, "full");
    let bearer = |addr: &str, token: &str| {
        upgrade(
            addr,
            "/",
            addr,
            &format!("Authorization: Bearer {token}\r\n"),
        )
    };
    assert_eq!(bearer(&addr, &token), 101);

    let mut daemon = daemon;
    daemon.stop().unwrap();
    let daemon = start_again(daemon);
    let deadline = Instant::now() + TIMEOUT;
    let addr = loop {
        let status = daemon.legacy(r#"{"op":"remote_status"}"#);
        if let Some(addr) = status["listen"].as_str() {
            break addr.to_owned();
        }
        assert!(
            Instant::now() < deadline,
            "no listener after restart: {status}"
        );
        thread::sleep(Duration::from_millis(20));
    };
    assert_eq!(
        bearer(&addr, &token),
        101,
        "a persisted device must survive"
    );
    assert_eq!(bearer(&addr, &revoked), 401, "a revoked device stays out");
    let unknown = "A".repeat(43);
    assert_eq!(bearer(&addr, &unknown), 401);
    assert_eq!(bearer(&addr, "not-a-token"), 401);
}

#[test]
fn turning_off_says_what_stays_reachable_and_drops_the_code() {
    let daemon = start(Some("127.0.0.1:0"));
    let on = set(&daemon, true, Some("loopback"));
    let addr = on["listen"].as_str().unwrap().to_owned();
    let code = daemon.legacy(r#"{"op":"pair","label":"late"}"#);
    let code = code["code"].as_str().unwrap().to_owned();
    // tailscale serve set up by hand, pointing at perch.
    let manual = json!({"TCP": {"443": {"HTTPS": true}},
        "Web": {"box.example.ts.net:443": {"Handlers": {"/": {"Proxy": format!("http://{addr}")}}}}});
    std::fs::write(dir(&daemon).join("serve.json"), manual.to_string()).unwrap();

    let off = set(&daemon, false, None);
    assert_eq!(off["ok"], true, "{off}");
    assert_eq!(off["enabled"], false);
    let still: Vec<&str> = off["still_reachable"]
        .as_array()
        .unwrap()
        .iter()
        .map(|note| note.as_str().unwrap())
        .collect();
    assert!(
        still
            .iter()
            .any(|note| note.contains("[server] listen is set in config.toml")),
        "{off}"
    );
    assert!(
        still
            .iter()
            .any(|note| note.contains("set up outside perch")),
        "{off}"
    );
    // The hand-made serve stays.
    assert_eq!(serve_json(&daemon), manual);
    assert!(!log(&daemon).iter().any(|line| line.ends_with("off")));
    // The code issued while on no longer pairs.
    let (status, reply) = redeem(&addr, &addr, &code);
    assert_ne!(status, 200, "{reply}");
}

#[test]
fn a_domain_of_ones_own_is_allowed_and_removed_when_turned_off() {
    let daemon = start(None);
    let domain = |url: &str| {
        daemon.legacy(
            &json!({"op": "remote_set", "enabled": true, "method": "loopback", "public_url": url})
                .to_string(),
        )
    };
    for bad in [
        "http://perch.example.com",
        "https://perch.example.com/path",
        "https://user@perch.example.com",
        "https://perch.example.com:443",
        "https://a.example,b.example",
        "https://localhost",
        "perch.example.com",
    ] {
        assert_eq!(domain(bad)["ok"], false, "{bad}");
    }
    let tailscale = daemon.legacy(
        r#"{"op":"remote_set","enabled":true,"method":"tailscale","public_url":"https://a.example.com"}"#,
    );
    assert_eq!(tailscale["ok"], false, "{tailscale}");
    let on = domain("https://Perch.Example.com/");
    assert_eq!(on["ok"], true, "{on}");
    assert_eq!(on["url"], "https://perch.example.com");
    assert_eq!(
        config(&daemon).server.public_url.as_deref(),
        Some("https://perch.example.com")
    );
    // Switching to Tailscale drops the domain perch wrote.
    let on = set(&daemon, true, Some("tailscale"));
    assert_eq!(on["ok"], true, "{on}");
    assert!(on["url"].as_str().unwrap().ends_with(".ts.net"), "{on}");
    let on = domain("https://perch.example.com");
    assert_eq!(on["url"], "https://perch.example.com", "{on}");
    // A proxy that rewrites Host to the listener and adds no forwarding
    // headers: the browser's Origin still says it is remote.
    let addr = on["listen"].as_str().unwrap().to_owned();
    let full = pair_at(&daemon, &addr, "full");
    let local_origin = format!("http://{addr}");
    for (origin, local) in [
        ("https://perch.example.com", false),
        (local_origin.as_str(), true),
    ] {
        let mut socket = attach_with(&addr, &addr, &full, &[("origin", origin)]);
        let status = request(&mut socket, 1, Request::RemoteStatus);
        assert_eq!(status["can_control"], local, "{origin}: {status}");
    }
    let off = set(&daemon, false, None);
    assert_eq!(off["ok"], true, "{off}");
    assert_eq!(config(&daemon).server.public_url, None);
}

/// #173: settings change config.toml, which names programs the daemon runs,
/// so only a full device outside every pane may read or change them.
#[test]
fn settings_need_a_full_device_outside_a_pane() {
    let daemon = start(None);
    let on = set(&daemon, true, Some("loopback"));
    let addr = on["listen"].as_str().unwrap().to_owned();
    let full = pair_at(&daemon, &addr, "full");
    let view = pair_at(&daemon, &addr, "view");
    let change = |model: &str| Request::SettingsSet {
        values: [("small_model.model".to_string(), json!(model))].into(),
    };

    let mut socket = attach_with(&addr, &addr, &full, &[]);
    let kept = request(&mut socket, 1, change("from-full"));
    assert_eq!(kept["ok"], true, "{kept}");
    assert_eq!(config(&daemon).small_model.model, "from-full");

    let mut socket = attach_with(&addr, &addr, &view, &[]);
    socket
        .send(
            transport::encode_client(&ClientMsg::Request {
                id: 1,
                req: change("from-view"),
            })
            .unwrap(),
        )
        .unwrap();
    let refused = loop {
        if let ServerMsg::Reply { id: 1, result } = receive(&mut socket) {
            break result;
        }
    };
    assert!(refused.unwrap_err().contains("view-only"));

    // From inside a pane: over TCP with the full token, and the local socket.
    let dir = dir(&daemon);
    let requests = r#"[{"op": "remote_set", "enabled": False},
                             {"op": "pair", "label": "agent"},
                             {"op": "remote_status"}]"#;
    assert!(PANE_CLIENT.contains(requests));
    let script = dir.join("settings-client.py");
    let out = dir.join("settings-client.out");
    std::fs::write(
        &script,
        PANE_CLIENT.replace(
            requests,
            r#"[{"op": "settings_set", "values": {"small_model.model": "from-pane"}},
                             {"op": "settings"}]"#,
        ),
    )
    .unwrap();
    let legacy = dir.join("settings-legacy.py");
    let legacy_out = dir.join("settings-legacy.out");
    std::fs::write(
        &legacy,
        r#"import socket, sys
with open(sys.argv[2], "w") as out:
    for line in ['{"op":"settings_set","values":{"small_model.model":"from-pane"}}',
                 '{"op":"settings"}']:
        s = socket.socket(socket.AF_UNIX)
        s.connect(sys.argv[1])
        s.sendall(line.encode() + b"\n")
        out.write(s.makefile().readline())
    out.write("end\n")
"#,
    )
    .unwrap();
    let command = format!(
        "sh -c 'python3 -I \"{}\" \"{addr}\" \"{full}\" \"{}\" {PROTOCOL_VERSION}; \
         python3 -I \"{}\" \"{}\" \"{}\"; exec sleep 30'",
        script.display(),
        out.display(),
        legacy.display(),
        daemon.socket.display(),
        legacy_out.display(),
    );
    daemon.legacy(&json!({"op": "spawn", "command": command}).to_string());
    let read = |path: &Path| {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            if let Ok(text) = std::fs::read_to_string(path)
                && text.ends_with("end\n")
            {
                return text
                    .lines()
                    .filter(|line| *line != "end")
                    .map(|line| serde_json::from_str::<Value>(line).unwrap())
                    .collect::<Vec<_>>();
            }
            assert!(Instant::now() < deadline, "pane did not finish");
            thread::sleep(Duration::from_millis(20));
        }
    };
    let tcp: Vec<Value> = read(&out).into_iter().map(|r| r["Ok"].clone()).collect();
    let local = read(&legacy_out);
    assert_eq!(tcp.len() + local.len(), 4);
    for refused in tcp.iter().chain(&local) {
        assert_eq!(refused["ok"], false, "{refused}");
        let error = refused["error"].as_str().unwrap();
        assert!(error.contains("inside a perch pane"), "{refused}");
        assert!(!refused.to_string().contains("from-full"), "{refused}");
    }
    assert_eq!(config(&daemon).small_model.model, "from-full");
}
