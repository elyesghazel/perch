//! Whether a daemon answers, and how fast: `HEAD /` without credentials, over
//! a connection that is kept between checks.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::Url;
use tauri::http::Response;
use ureq::tls::{RootCerts, TlsConfig};
use ureq::{Agent, Body};

use crate::protocol_version::PROTOCOL_HEADER;

#[derive(Debug)]
pub struct Probe {
    pub ms: u32,
    pub protocol: Option<u32>,
}

const TIMEOUT: Duration = Duration::from_secs(5);
/// Longer than the time between two checks: the page asks every 15 s.
const KEEP: Duration = Duration::from_secs(60);

/// Per origin, the client holding the connection of the last good check.
static KEPT: Mutex<BTreeMap<String, Agent>> = Mutex::new(BTreeMap::new());

fn kept() -> MutexGuard<'static, BTreeMap<String, Agent>> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

/// The round trip in milliseconds, or why the daemon can't be reached. The
/// requests carry no token, cookie, query or fragment and follow no redirect.
pub fn probe(url: &Url) -> Result<Probe, String> {
    let mut root = url.clone();
    root.set_path("/");
    root.set_query(None);
    root.set_fragment(None);
    let origin = root.origin().ascii_serialization();
    let before = kept().get(&origin).cloned();
    // A kept connection can be dead without knowing it (the network changed),
    // so only a new one may call a daemon unreachable.
    let (ms, response) = match before.and_then(|agent| measure(&agent, &root).ok()) {
        Some(measured) => measured,
        None => {
            let agent = agent(&root);
            let measured = measure(&agent, &root);
            match measured {
                Ok(_) => kept().insert(origin, agent),
                Err(_) => kept().remove(&origin),
            };
            measured.map_err(|e| e.to_string())?
        }
    };
    let status = response.status().as_u16();
    // `tailscale serve` and other proxies answer 502 for a daemon that is down.
    if status >= 500 {
        return Err(format!("the server answered HTTP {status}"));
    }
    // A redirect or error from a proxy says nothing about the daemon version.
    let protocol = response
        .status()
        .is_success()
        .then(|| {
            response
                .headers()
                .get(PROTOCOL_HEADER)?
                .to_str()
                .ok()?
                .parse()
                .ok()
        })
        .flatten();
    Ok(Probe { ms, protocol })
}

fn agent(root: &Url) -> Agent {
    let mut config = Agent::config_builder()
        .timeout_global(Some(TIMEOUT))
        .max_idle_age(KEEP)
        .max_redirects(0)
        .max_redirects_will_error(false)
        .http_status_as_error(false)
        // The system's roots, as the webview that loads the page uses them.
        .tls_config(
            TlsConfig::builder()
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        );
    if super::target::is_loopback(root) {
        config = config.proxy(None);
    }
    config.build().into()
}

/// Ask twice and time the second: the first may have to connect, which takes
/// several round trips. `HEAD`, as a connection with an unread body is closed.
fn measure(agent: &Agent, root: &Url) -> Result<(u32, Response<Body>), ureq::Error> {
    agent.head(root.as_str()).call()?;
    let start = Instant::now();
    let response = agent.head(root.as_str()).call()?;
    let ms = start.elapsed().as_millis().clamp(1, u128::from(u32::MAX)) as u32;
    Ok((ms, response))
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::thread;

    use super::*;

    /// The next request's head, or nothing once the other side is done.
    fn request(stream: &mut TcpStream) -> Option<String> {
        let mut request = Vec::new();
        let mut byte = [0];
        while !request.ends_with(b"\r\n\r\n") {
            if stream.read(&mut byte).ok()? == 0 {
                return None;
            }
            request.push(byte[0]);
        }
        Some(String::from_utf8_lossy(&request).into_owned())
    }

    /// Answer both requests of one check with `answer`; returns the URL and
    /// what was asked.
    fn once(answer: impl Into<String>) -> (Url, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let url = format!("http://127.0.0.1:{port}/deep?x=1#pair=SECRET");
        let answer = answer.into();
        let seen = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            (0..2)
                .map(|_| {
                    let asked = request(&mut stream).unwrap();
                    stream.write_all(answer.as_bytes()).unwrap();
                    asked
                })
                .collect()
        });
        (url.parse().unwrap(), seen)
    }

    /// A proxy that keeps connections open, and takes `setup` for each new one
    /// (what TCP and TLS cost over a real network). Counts the connections.
    fn keeping(setup: Duration) -> (Url, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let url = format!("http://127.0.0.1:{port}/").parse().unwrap();
        let connections = Arc::new(AtomicUsize::new(0));
        let count = connections.clone();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                count.fetch_add(1, Ordering::SeqCst);
                thread::spawn(move || {
                    thread::sleep(setup);
                    while request(&mut stream).is_some() {
                        let answer = "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n";
                        stream.write_all(answer.as_bytes()).unwrap();
                    }
                });
            }
        });
        (url, connections)
    }

    #[test]
    fn a_later_check_reuses_the_connection() {
        let (url, connections) = keeping(Duration::ZERO);
        probe(&url).unwrap();
        probe(&url).unwrap();
        assert_eq!(connections.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_dead_connection_is_replaced_and_a_daemon_that_left_is_offline() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let url: Url = format!("http://127.0.0.1:{port}/").parse().unwrap();
        // Two connections, each good for one check and hung up on at the next;
        // after the second nothing listens.
        thread::spawn(move || {
            let mut listener = Some(listener);
            for last in [false, true] {
                let (mut stream, _) = listener.as_ref().unwrap().accept().unwrap();
                for _ in 0..2 {
                    request(&mut stream).unwrap();
                    let answer = "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n";
                    stream.write_all(answer.as_bytes()).unwrap();
                }
                request(&mut stream);
                if last {
                    listener = None;
                }
            }
        });
        probe(&url).unwrap();
        probe(&url).unwrap();
        assert!(probe(&url).is_err());
    }

    #[test]
    fn setting_up_the_connection_is_not_part_of_the_round_trip() {
        let setup = Duration::from_millis(500);
        let (url, _) = keeping(setup);
        let first = probe(&url).unwrap();
        assert!(u128::from(first.ms) < setup.as_millis(), "{} ms", first.ms);
    }

    #[test]
    fn a_daemon_that_answers_is_online() {
        let (url, seen) = once("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        let probe = probe(&url).unwrap();
        assert!(probe.ms >= 1);
        assert_eq!(probe.protocol, None);
        let request = seen.join().unwrap();
        assert!(request.starts_with("HEAD / HTTP/1.1\r\n"), "{request}");
        assert!(!request.contains("SECRET"), "{request}");
        assert!(!request.to_lowercase().contains("cookie"), "{request}");
    }

    #[test]
    fn only_a_successful_response_with_a_numeric_version_reports_a_protocol() {
        for (status, header, protocol) in [
            ("200 OK", "3", Some(3)),
            ("200 OK", "garbled", None),
            ("302 Found", "3", None),
            ("403 Forbidden", "3", None),
        ] {
            let response = format!(
                "HTTP/1.1 {status}\r\n{PROTOCOL_HEADER}: {header}\r\nContent-Length: 0\r\n\r\n"
            );
            let (url, seen) = once(response);
            assert_eq!(probe(&url).unwrap().protocol, protocol);
            seen.join().unwrap();
        }
    }

    #[test]
    fn a_proxy_without_its_daemon_is_offline() {
        let (url, seen) = once("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
        assert!(probe(&url).unwrap_err().contains("502"));
        seen.join().unwrap();
    }

    #[test]
    fn a_redirect_is_not_followed() {
        let (url, seen) =
            once("HTTP/1.1 302 Found\r\nLocation: http://192.0.2.1/\r\nContent-Length: 0\r\n\r\n");
        assert!(probe(&url).is_ok());
        seen.join().unwrap();
    }

    #[test]
    fn nothing_listening_is_offline() {
        let port = {
            let l = TcpListener::bind("127.0.0.1:0").unwrap();
            l.local_addr().unwrap().port()
        };
        assert!(probe(&format!("http://127.0.0.1:{port}/").parse().unwrap()).is_err());
    }
}
