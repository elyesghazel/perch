//! Loopback TCP access for paired devices: the listener address, `Host`,
//! `Origin` and token checks, scopes, and the pairing exchange.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::auth::{self, Access, Device, PairingStore, Reject, Scope};
use crate::config::ServerConfig;
use crate::proto::ClientMsg;

use super::watchers::{Hook, HookAdmission, MAX_HOOK_BODY};

/// Cookie a served web app authenticates with over plain http (HttpOnly,
/// SameSite=Strict). Cookies are scoped per host, not per port.
pub const COOKIE: &str = "perch_token";
/// The same cookie over https: `Secure`, and the prefix pins it to this host.
pub const HOST_COOKIE: &str = "__Host-perch_token";
/// How long a browser keeps either cookie: the daemon's idle limit for a
/// browser device (30 days). `POST /session` sets it again while the device is
/// in use (#180). Revoking the device ends it sooner: the daemon checks every
/// token.
const COOKIE_MAX_AGE: u64 = auth::BROWSER_IDLE_SECS;
const MAX_HEAD: u64 = 8 * 1024;
const MAX_BODY: usize = 1024;
const MAX_LABEL: usize = 64;

/// The one switch that lets `[server] listen` be a non-loopback address. Only
/// the container image's entrypoint sets it (#59), on the daemon it starts,
/// where the host publishes the port on 127.0.0.1.
pub const ALLOW_NON_LOOPBACK_ENV: &str = "PERCH_ALLOW_NON_LOOPBACK_LISTEN";

/// Whether the environment turns the opt-in on: exactly `1`.
pub fn non_loopback_opt_in() -> bool {
    std::env::var(ALLOW_NON_LOOPBACK_ENV).is_ok_and(|value| value == "1")
}

/// Parse `[server] listen` and refuse anything but a loopback address.
pub fn parse_listen(value: &str) -> Result<SocketAddr> {
    parse_listen_with(value, false)
}

/// [`parse_listen`], except that `allow_non_loopback` accepts any address. Only
/// the daemon's own `[server] listen` takes it: the connector listener and
/// remote access turned on at runtime stay loopback only.
pub fn parse_listen_with(value: &str, allow_non_loopback: bool) -> Result<SocketAddr> {
    let addr: SocketAddr = value.trim().parse().with_context(|| {
        format!("[server] listen = \"{value}\": use an IP and port like \"127.0.0.1:7878\"")
    })?;
    ensure!(
        allow_non_loopback || addr.ip().is_loopback(),
        "refusing to listen on {addr}: [server] listen must be a loopback address \
         (127.0.0.1 or ::1). Use `tailscale serve` for remote access."
    );
    Ok(addr)
}

/// The device store: `$XDG_STATE_HOME/perch/devices.toml` (default ~/.local/state).
pub fn devices_path() -> Result<PathBuf> {
    Ok(crate::ipc::state_dir()?.join("devices.toml"))
}

/// Split `scheme://authority[/]` into the origin and the authority.
fn parse_url(url: &str) -> Result<(String, String)> {
    let url = url.trim().trim_end_matches('/');
    let (scheme, authority) = url
        .split_once("://")
        .with_context(|| format!("public_url \"{url}\" needs a scheme, e.g. https://host"))?;
    ensure!(
        matches!(scheme, "http" | "https") && !authority.is_empty() && !authority.contains('/'),
        "public_url \"{url}\" must be http(s)://host[:port] without a path"
    );
    Ok((format!("{scheme}://{authority}"), authority.to_owned()))
}

/// A domain the user puts in front of the listener (#35), as `public_url`:
/// https with a plain host and port, nothing that could smuggle a second host
/// into the `Host` and `Origin` allowlists.
pub(super) fn own_domain(url: &str) -> Result<String> {
    let (origin, authority) = parse_url(url)?;
    let origin = origin.to_ascii_lowercase();
    let (host, port) = match authority.rsplit_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority.as_str(), None),
    };
    ensure!(
        origin.starts_with("https://")
            && host.len() <= 253
            && host.contains('.')
            && host.split('.').all(|label| {
                !label.is_empty() && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            })
            && port.is_none_or(|p| p.parse::<u16>().is_ok_and(|p| p != 0 && p != 443)),
        "give your domain as https://perch.example.com (with a port only when it isn't 443)"
    );
    Ok(origin)
}

/// What the upgrade request proved about the client.
#[derive(Debug)]
pub enum Auth {
    Device(Device),
    /// A checked browser origin without header credentials: the first `hello`
    /// must carry a valid token.
    Hello,
}

/// Headers a proxy in front of the listener adds: `tailscale serve`, a
/// reverse proxy. A request with any of them did not come straight from a
/// program on this machine.
pub(super) fn proxied(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("x-forwarded-")
        || name.starts_with("tailscale-")
        || matches!(
            name.as_str(),
            "forwarded" | "x-real-ip" | "via" | "cf-connecting-ip" | "true-client-ip"
        )
}

/// The credentials and checked headers of one HTTP request. A repeated header
/// is ambiguous and rejected.
#[derive(Default)]
pub struct Head<'a> {
    pub host: Option<&'a str>,
    pub origin: Option<&'a str>,
    pub authorization: Option<&'a str>,
    pub cookie: Option<&'a str>,
    proxied: bool,
}

impl<'a> Head<'a> {
    pub fn from_pairs(pairs: impl IntoIterator<Item = (&'a str, &'a str)>) -> Result<Self, Reject> {
        let mut head = Head::default();
        for (name, value) in pairs {
            head.proxied |= proxied(name);
            let (slot, reject) = match name.to_ascii_lowercase().as_str() {
                "host" => (&mut head.host, Reject::BadHost),
                "origin" => (&mut head.origin, Reject::BadOrigin),
                "authorization" => (&mut head.authorization, Reject::MissingOrInvalidToken),
                "cookie" => (&mut head.cookie, Reject::MissingOrInvalidToken),
                _ => continue,
            };
            if slot.replace(value).is_some() {
                return Err(reject);
            }
        }
        Ok(head)
    }
}

struct Devices {
    store: PairingStore,
    /// The label the issuer chose for the outstanding code.
    label: Option<String>,
}

/// Where the listener is and which names reach it. Replaced when remote
/// access is turned on or off at runtime (#64).
struct Origins {
    addr: SocketAddr,
    url: String,
    hosts: Vec<String>,
    own_origins: Vec<String>,
}

impl Origins {
    fn new(addr: SocketAddr, public_url: Option<&str>, extra: &[String]) -> Result<Self> {
        let port = addr.port();
        let mut hosts = vec![addr.to_string(), format!("localhost:{port}")];
        let mut own_origins = vec![format!("http://{addr}"), format!("http://localhost:{port}")];
        let url = match public_url {
            Some(url) => {
                let (origin, authority) = parse_url(url)?;
                hosts.push(authority);
                own_origins.push(origin.clone());
                origin
            }
            None => format!("http://{addr}"),
        };
        hosts.extend(extra.iter().cloned());
        Ok(Self {
            addr,
            url,
            hosts,
            own_origins,
        })
    }

    /// Whether the listener is on a loopback address. Only then can a request
    /// come from a browser on this machine: on any other address, whatever
    /// reaches it (a container network, a published port) is not "local", so
    /// no local-only credential is issued or accepted.
    fn loopback(&self) -> bool {
        self.addr.ip().is_loopback()
    }

    fn alternate_loopback(&self) -> bool {
        self.loopback() && self.url != format!("http://{}", self.addr)
    }
}

pub struct Remote {
    pub(super) hooks: Arc<HookAdmission>,
    allowed_hosts: Vec<String>,
    app_origins: Vec<String>,
    /// None while no TCP listener runs.
    origins: RwLock<Option<Origins>>,
    devices: Mutex<Devices>,
}

impl Remote {
    /// The device store, without a listener yet (see `set_listener`).
    pub fn open(cfg: &ServerConfig, devices: &Path) -> Result<Self> {
        let store = PairingStore::open(devices)
            .with_context(|| format!("opening {}", devices.display()))?;
        Ok(Self {
            hooks: Arc::default(),
            allowed_hosts: cfg.allowed_hosts.clone(),
            app_origins: cfg.allowed_origins.clone(),
            origins: RwLock::new(None),
            devices: Mutex::new(Devices { store, label: None }),
        })
    }

    /// Point the `Host` and `Origin` allowlists and pairing links at a listener
    /// on `addr` reached at `public_url`, or at none.
    pub fn set_listener(&self, listener: Option<(SocketAddr, Option<&str>)>) -> Result<()> {
        let origins = match listener {
            Some((addr, url)) => Some(Origins::new(addr, url, &self.allowed_hosts)?),
            None => None,
        };
        let mut current = self.origins.write().unwrap_or_else(|p| p.into_inner());
        if current.as_ref().map(|origin| origin.addr) != origins.as_ref().map(|origin| origin.addr)
        {
            let mut devices = self.devices();
            devices.store.clear_local();
            devices.store.cancel();
            devices.label = None;
        }
        *current = origins;
        Ok(())
    }

    fn origins(&self) -> std::sync::RwLockReadGuard<'_, Option<Origins>> {
        self.origins.read().unwrap_or_else(|p| p.into_inner())
    }

    pub fn addr(&self) -> Option<SocketAddr> {
        self.origins().as_ref().map(|o| o.addr)
    }

    /// The URL devices use: the public URL, else the loopback listener.
    pub fn url(&self) -> Option<String> {
        self.origins().as_ref().map(|o| o.url.clone())
    }

    /// Whether `host` names the loopback listener itself (not a public URL or
    /// an allowed forwarder name).
    pub fn is_loopback_host(&self, host: Option<&str>) -> bool {
        let origins = self.origins();
        let (Some(origins), Some(host)) = (origins.as_ref(), host) else {
            return false;
        };
        is_loopback_host(origins, host)
    }

    fn devices(&self) -> MutexGuard<'_, Devices> {
        self.devices
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
    }

    fn check_host_origin(&self, head: &Head) -> Result<(), Reject> {
        let origins = self.origins();
        let origins = origins.as_ref().ok_or(Reject::BadHost)?;
        auth::check_host(head.host, &origins.hosts)?;
        if head.origin.is_some() {
            auth::check_origin(head.origin, &origins.own_origins, &self.app_origins)?;
        }
        Ok(())
    }

    /// The Host allowlist alone, for port previews (#47): their sandboxed
    /// pages have an opaque origin and carry no credentials but the path's.
    pub fn check_host(&self, head: &Head) -> Result<(), Reject> {
        let origins = self.origins();
        let origins = origins.as_ref().ok_or(Reject::BadHost)?;
        auth::check_host(head.host, &origins.hosts)
    }

    /// A static GET of the web client carries no credentials and needs none,
    /// but gets the same Host and Origin checks as an upgrade.
    pub fn check_static(&self, head: &Head) -> Result<(), Reject> {
        self.check_host_origin(head)
    }

    /// Check a WebSocket upgrade. Host and Origin first (403), then credentials
    /// (401). The query string is never read. Native clients (no Origin) must
    /// send `Authorization: Bearer`; a checked browser origin may instead send the
    /// token in its first `hello`.
    pub fn check_upgrade(
        &self,
        head: &Head,
        ends: (SocketAddr, SocketAddr),
    ) -> Result<Auth, Reject> {
        self.check_host_origin(head)?;
        let presented = head.authorization.is_some()
            || head.cookie.is_some_and(|cookie| {
                cookie
                    .split(';')
                    .filter_map(|pair| pair.trim().split_once('='))
                    .any(|(name, _)| name == COOKIE || name == HOST_COOKIE)
            });
        let token = auth::request_token(head.authorization, head.cookie, HOST_COOKIE)
            .or_else(|| auth::request_token(head.authorization, head.cookie, COOKIE));
        match token {
            Some(token) => self
                .verify_request(head, token, Some(ends))
                .map(Auth::Device)
                .ok_or(Reject::MissingOrInvalidToken),
            None if !presented && head.origin.is_some() => Ok(Auth::Hello),
            None => Err(Reject::MissingOrInvalidToken),
        }
    }

    /// Check a file transfer: `Host` and `Origin` as for an upgrade, then a
    /// device token from `Authorization` or the cookie (never the query
    /// string, never a later `hello`), then full scope: a view-only device may
    /// neither write files nor fetch them. On the cookie alone, a browser
    /// (`site` is its `Sec-Fetch-Site`) must say the request is the app's own,
    /// and a write must name one of the served origins: cookies are shared by
    /// every port of a host.
    pub fn check_files(
        &self,
        head: &Head,
        writes: bool,
        site: Option<&str>,
        stream: &TcpStream,
    ) -> Result<Device, Reject> {
        self.check_host_origin(head)?;
        let token = auth::request_token(head.authorization, head.cookie, HOST_COOKIE)
            .or_else(|| auth::request_token(head.authorization, head.cookie, COOKIE))
            .ok_or(Reject::MissingOrInvalidToken)?;
        if head.authorization.is_none() {
            if site.is_some_and(|site| !matches!(site, "same-origin" | "none")) {
                return Err(Reject::BadOrigin);
            }
            if writes {
                let own = self.origins().as_ref().map(|o| o.own_origins.clone());
                auth::check_origin(head.origin, &own.unwrap_or_default(), &[])?;
            }
        }
        let ends = stream.local_addr().ok().zip(stream.peer_addr().ok());
        let device = self
            .verify_request(head, token, ends)
            .ok_or(Reject::MissingOrInvalidToken)?;
        if device.scope != Scope::Full {
            return Err(Reject::InsufficientScope);
        }
        Ok(device)
    }

    fn verify_request(
        &self,
        head: &Head,
        token: &str,
        ends: Option<(SocketAddr, SocketAddr)>,
    ) -> Option<Device> {
        if let Some(device) = self.verify(token) {
            return Some(device);
        }
        if head.authorization.is_some() {
            return None;
        }
        let origins = self.origins();
        if !local_browser_request(head, origins.as_ref()?, ends) {
            return None;
        }
        self.devices().store.verify_local(token)
    }

    pub fn verify(&self, token: &str) -> Option<Device> {
        self.devices().store.verify(token)
    }

    /// The actor's periodic device pass (#180): see [`PairingStore::sweep`].
    pub fn sweep(&self, attached: &[String]) -> Vec<String> {
        self.devices().store.sweep(attached)
    }

    /// Devices found expired since the last call, to drop like revoked ones.
    /// The actor asks every tick: a listener that holds the store across a
    /// file write makes it skip a tick rather than wait.
    pub fn take_expired(&self) -> Vec<String> {
        match self.devices.try_lock() {
            Ok(mut devices) => devices.store.take_expired(),
            Err(std::sync::TryLockError::Poisoned(poison)) => {
                poison.into_inner().store.take_expired()
            }
            Err(std::sync::TryLockError::WouldBlock) => Vec::new(),
        }
    }

    /// Whether the device still exists. The actor checks this on attach, so a
    /// revoke that races a handshake still drops the connection.
    pub fn active(&self, id: &str) -> bool {
        self.devices().store.list().any(|device| device.id == id)
    }

    pub fn persistent_device(&self, id: &str) -> bool {
        self.devices().store.persistent_device(id)
    }

    pub fn issue(&self, scope: Scope, label: Option<String>) -> Result<Value> {
        if let Some(label) = &label {
            check_label(label)?;
        }
        let origins = self.origins();
        let current = origins.as_ref().context(NO_LISTENER)?;
        let (url, addr) = (&current.url, current.addr);
        let mut devices = self.devices();
        let code = devices.store.issue(scope)?;
        devices.label = label;
        let pair_url = format!("{url}/#pair={code}");
        Ok(json!({
            "ok": true,
            "code": code,
            "url": url,
            // The listener this daemon really bound (7878 may have been
            // taken): the desktop app pairs itself here, never at a guess.
            "listen": format!("http://{addr}"),
            "local_browser": cfg!(target_os = "linux") && current.alternate_loopback(),
            // False in the container (#59): `perch pair` words its hint by it.
            "loopback_listen": current.loopback(),
            "qr": qr_modules(&pair_url),
            "pair_url": pair_url,
            "scope": scope,
            "expires_in": 300,
        }))
    }

    /// These cookies are only accepted on a direct socket owned by this UID.
    /// No browser pairing endpoint issues them, and they never work as bearer
    /// tokens or on a forwarded request.
    pub fn desktop_login(&self, listen: SocketAddr, id: Option<&str>) -> Result<Value> {
        ensure!(
            cfg!(target_os = "linux"),
            "desktop login needs Linux peer verification"
        );
        let origins = self.origins();
        let current = origins.as_ref().context(NO_LISTENER)?;
        ensure!(current.addr == listen, "the local listener changed");
        ensure!(
            current.loopback(),
            "desktop login needs a loopback listener"
        );
        let login = self.devices().store.desktop_login(id)?;
        Ok(match login {
            Some((token, device)) => json!({
                "ok": true, "device": device.id, "token": token,
                "listen": format!("http://{}", current.addr),
            }),
            None => json!({"ok": true, "revoked": true}),
        })
    }

    /// Drop the outstanding pairing code (remote access was turned off).
    pub fn cancel_code(&self) {
        let mut devices = self.devices();
        devices.store.cancel();
        devices.label = None;
    }

    pub fn list(&self) -> Value {
        let devices: Vec<Device> = self.devices().store.list().cloned().collect();
        json!({"ok": true, "devices": devices})
    }

    /// Revoke by id or unique label. Returns the revoked device's id.
    pub fn revoke(&self, key: &str) -> Result<Option<String>> {
        let mut devices = self.devices();
        let id = match devices.store.list().find(|device| device.id == key) {
            Some(device) => device.id.clone(),
            None => {
                let mut matches = devices.store.list().filter(|device| device.label == key);
                let Some(device) = matches.next() else {
                    return Ok(None);
                };
                ensure!(
                    matches.next().is_none(),
                    "label is ambiguous; use a device ID"
                );
                device.id.clone()
            }
        };
        devices.store.revoke(&id)?;
        Ok(Some(id))
    }

    fn redeem(
        &self,
        code: &str,
        label: Option<&str>,
        local: bool,
        browser: bool,
    ) -> Result<(String, Device), Redeem> {
        let mut devices = self.devices();
        let label = devices
            .label
            .clone()
            .or_else(|| label.map(str::to_owned))
            .unwrap_or_else(|| "device".into());
        let redeemed = if local {
            devices.store.redeem_local(code.trim(), &label)
        } else if browser {
            devices.store.redeem_browser(code.trim(), &label)
        } else {
            devices.store.redeem_device(code.trim(), &label)
        };
        match redeemed {
            Ok(result) => {
                devices.label = None;
                Ok(result)
            }
            Err(error) => Err(match error.to_string().as_str() {
                auth::ERR_RATE_LIMIT => Redeem::RateLimited,
                auth::ERR_BAD_CODE => Redeem::BadCode,
                auth::ERR_BURNED => Redeem::Burned,
                _ => Redeem::Failed,
            }),
        }
    }

    /// `POST /hook/<id>` for a webhook watcher (#30): the request, its
    /// credentials still unchecked (the secret stays with the daemon), or
    /// None when it was already refused. `Host` is checked like everywhere;
    /// a request with an `Origin` comes from a web page and is refused.
    pub fn read_hook(&self, request: impl Read, stream: &TcpStream) -> Result<Option<Hook>> {
        let mut reader = BufReader::new(request.take(MAX_HEAD + MAX_HOOK_BODY as u64));
        let mut line = String::new();
        reader.read_line(&mut line)?;
        let mut parts = line.split_whitespace();
        let (method, target) = (parts.next(), parts.next());
        let mut headers = Vec::new();
        loop {
            let mut header = String::new();
            if reader.read_line(&mut header)? == 0 {
                bail!("truncated request");
            }
            let header = header.trim_end_matches(['\r', '\n']);
            if header.is_empty() {
                break;
            }
            let Some((name, value)) = header.split_once(':') else {
                respond(stream, 400, &json!({"error": "bad header"}))?;
                return Ok(None);
            };
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_owned()));
        }
        let id = target
            .and_then(|t| t.strip_prefix("/hook/"))
            .and_then(|id| id.parse::<u64>().ok());
        let (Some("POST"), Some(id)) = (method, id) else {
            respond(stream, 404, &json!({"error": "not found"}))?;
            return Ok(None);
        };
        let head = match Head::from_pairs(headers.iter().map(|(n, v)| (n.as_str(), v.as_str()))) {
            Ok(head) => head,
            Err(reject) => return reject_http(stream, reject).map(|()| None),
        };
        if head.origin.is_some() {
            return reject_http(stream, Reject::BadOrigin).map(|()| None);
        }
        if let Err(reject) = self.check_host_origin(&head) {
            return reject_http(stream, reject).map(|()| None);
        }
        let one = |wanted: &str| {
            let mut found = headers.iter().filter(|(n, _)| n == wanted);
            let first = found.next().map(|(_, v)| v.as_str());
            first.filter(|_| found.next().is_none())
        };
        let length = one("content-length")
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|length| *length <= MAX_HOOK_BODY);
        let Some(length) =
            length.filter(|_| !headers.iter().any(|(name, _)| name == "transfer-encoding"))
        else {
            respond(stream, 400, &json!({"error": "bad content length"}))?;
            return Ok(None);
        };
        let mut body = vec![0; length];
        reader.read_exact(&mut body)?;
        Ok(Some(Hook {
            id,
            authorization: head.authorization.map(str::to_owned),
            signature: one("x-hub-signature-256").map(str::to_owned),
            body,
        }))
    }

    /// `POST /pair` with `{"code": "...", "label": "..."}`. Unauthenticated, but
    /// Host and Origin are checked, codes are single use, and the store burns a
    /// code after repeated wrong guesses and rate-limits misses overall.
    /// `POST /session` renews the served app's cookie (see [`Self::renew`]).
    /// `request` replays the head already read from `stream`, then reads on.
    pub fn pair_http(&self, request: impl Read, stream: &TcpStream) -> Result<()> {
        let mut reader = BufReader::new(request.take(MAX_HEAD + MAX_BODY as u64));
        let mut line = String::new();
        reader.read_line(&mut line)?;
        let mut parts = line.split_whitespace();
        let (method, target) = (parts.next(), parts.next());
        let mut headers = Vec::new();
        loop {
            let mut header = String::new();
            if reader.read_line(&mut header)? == 0 {
                bail!("truncated request");
            }
            let header = header.trim_end_matches(['\r', '\n']);
            if header.is_empty() {
                break;
            }
            let Some((name, value)) = header.split_once(':') else {
                return respond(stream, 400, &json!({"error": "bad header"}));
            };
            headers.push((name.trim().to_owned(), value.trim().to_owned()));
        }
        if method != Some("POST") || !matches!(target, Some("/pair" | "/session")) {
            return respond(stream, 404, &json!({"error": "not found"}));
        }
        let head = match Head::from_pairs(headers.iter().map(|(n, v)| (n.as_str(), v.as_str()))) {
            Ok(head) => head,
            Err(reject) => return reject_http(stream, reject),
        };
        if target == Some("/session") {
            let mut site = headers
                .iter()
                .filter(|(name, _)| name.eq_ignore_ascii_case("sec-fetch-site"));
            let (first, repeated) = (site.next(), site.next().is_some());
            if repeated {
                return reject_http(stream, Reject::BadOrigin);
            }
            let ends = stream.local_addr().ok().zip(stream.peer_addr().ok());
            return self.renew(&head, first.map(|(_, v)| v.as_str()), ends, stream);
        }
        if let Err(reject) = self.check_host_origin(&head) {
            return reject_http(stream, reject);
        }
        let length = headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
            .and_then(|(_, value)| value.parse::<usize>().ok());
        let Some(length) = length.filter(|length| *length <= MAX_BODY) else {
            return respond(stream, 400, &json!({"error": "bad content length"}));
        };
        let mut body = vec![0; length];
        reader.read_exact(&mut body)?;

        #[derive(Deserialize)]
        struct PairBody {
            code: String,
            #[serde(default)]
            label: Option<String>,
        }
        let Ok(request) = serde_json::from_slice::<PairBody>(&body) else {
            return respond(
                stream,
                400,
                &json!({"error": "expected {\"code\", \"label\"}"}),
            );
        };
        if let Some(label) = &request.label
            && check_label(label).is_err()
        {
            return respond(stream, 400, &json!({"error": "bad label"}));
        }
        // Browsers using the alternate loopback link get only a session
        // credential, even when the configured URL also uses plain HTTP.
        let origins = self.origins();
        let Some(current) = origins.as_ref() else {
            return reject_http(stream, Reject::BadHost);
        };
        if let Err(reject) = auth::check_host(head.host, &current.hosts) {
            return reject_http(stream, reject);
        }
        let browser_origin = head
            .origin
            .filter(|origin| auth::check_origin(Some(origin), &current.own_origins, &[]).is_ok());
        if browser_origin.is_none()
            && let Some(origin) = head.origin
            && auth::check_origin(Some(origin), &[], &self.app_origins).is_err()
        {
            return reject_http(stream, Reject::BadOrigin);
        }
        let local = current.alternate_loopback()
            && browser_origin
                .and_then(plain_browser_host)
                .is_some_and(|host| is_plain_loopback_host(current, host));
        let ends = stream.local_addr().ok().zip(stream.peer_addr().ok());
        if local && !local_browser_request(&head, current, ends) {
            return reject_http(stream, Reject::BadOrigin);
        }
        let redeemed = self.redeem(
            &request.code,
            request.label.as_deref(),
            local,
            browser_origin.is_some(),
        );
        drop(origins);
        match redeemed {
            // The served web app gets only the cookie: no script ever sees the
            // token. Everyone else gets the token in the body and no cookie.
            Ok((token, device)) => match browser_origin {
                Some(origin) => {
                    let cookie = pairing_cookie(origin, &token, local);
                    respond_with(stream, 200, &[cookie], &json!({"device": device}))
                }
                None => respond(stream, 200, &json!({"token": token, "device": device})),
            },
            Err(Redeem::RateLimited) => respond(
                stream,
                429,
                &json!({"error": "too many attempts, wait a minute"}),
            ),
            Err(Redeem::BadCode) => respond(
                stream,
                401,
                &json!({"error": "invalid or expired pairing code"}),
            ),
            Err(Redeem::Burned) => respond(
                stream,
                401,
                &json!({"error": "pairing code invalidated after too many wrong attempts; \
                                  issue a new one with `perch pair`"}),
            ),
            Err(Redeem::Failed) => respond(stream, 500, &json!({"error": "pairing failed"})),
        }
    }
}

impl Remote {
    /// `POST /session` from the served app (#180): the cookie alone, from one
    /// of the daemon's own origins, same-origin by `Sec-Fetch-Site` when the
    /// browser sends it. A live device gets its cookie again with a fresh
    /// `Max-Age`; the token stays the same and nothing else is minted. A
    /// revoked device was removed from the store, so it can't come back here.
    fn renew(
        &self,
        head: &Head,
        site: Option<&str>,
        ends: Option<(SocketAddr, SocketAddr)>,
        stream: &TcpStream,
    ) -> Result<()> {
        if let Err(reject) = self.check_host_origin(head) {
            return reject_http(stream, reject);
        }
        if head.authorization.is_some() {
            return reject_http(stream, Reject::MissingOrInvalidToken);
        }
        if site.is_some_and(|site| !matches!(site, "same-origin" | "none")) {
            return reject_http(stream, Reject::BadOrigin);
        }
        let own = self.origins().as_ref().map(|o| o.own_origins.clone());
        let Some(origin) = head.origin.filter(|origin| {
            auth::check_origin(Some(origin), &own.unwrap_or_default(), &[]).is_ok()
        }) else {
            return reject_http(stream, Reject::BadOrigin);
        };
        let Some(token) = head.cookie.and_then(|cookie| {
            auth::cookie_token(cookie, HOST_COOKIE).or_else(|| auth::cookie_token(cookie, COOKIE))
        }) else {
            return reject_http(stream, Reject::MissingOrInvalidToken);
        };
        let renewal = self.devices().store.renew_browser(token);
        match renewal {
            auth::Renewal::Renewed(device) => {
                let cookie = pairing_cookie(origin, token, false);
                respond_with(
                    stream,
                    200,
                    &[cookie],
                    &json!({"device": device.id, "idle_days": COOKIE_MAX_AGE / 86_400}),
                )
            }
            auth::Renewal::Expired => respond(
                stream,
                401,
                &json!({"error": "pairing expired", "expired": true}),
            ),
            auth::Renewal::Unknown => {
                // An in-memory loopback session ends with the listener and
                // keeps its session cookie: nothing to renew.
                let local = self
                    .origins()
                    .as_ref()
                    .is_some_and(|origins| local_browser_request(head, origins, ends))
                    && self.devices().store.verify_local(token).is_some();
                if local {
                    respond(stream, 200, &json!({"session": true}))
                } else {
                    reject_http(stream, Reject::MissingOrInvalidToken)
                }
            }
        }
    }
}

fn pairing_cookie(origin: &str, token: &str, local_session: bool) -> String {
    let (name, secure) = if plain_browser_host(origin).is_some() {
        (COOKIE, "")
    } else {
        (HOST_COOKIE, "Secure; ")
    };
    let max_age = if local_session {
        String::new()
    } else {
        format!("; Max-Age={COOKIE_MAX_AGE}")
    };
    format!("Set-Cookie: {name}={token}; {secure}HttpOnly; SameSite=Strict; Path=/{max_age}")
}

fn plain_browser_host(origin: &str) -> Option<&str> {
    let (scheme, host) = origin.split_once("://")?;
    scheme.eq_ignore_ascii_case("http").then_some(host)
}

fn is_loopback_host(origins: &Origins, host: &str) -> bool {
    if !origins.loopback() {
        return false;
    }
    let port = origins.addr.port();
    let host = host.trim().to_ascii_lowercase();
    host == origins.addr.to_string()
        || host == format!("localhost:{port}")
        || host == format!("127.0.0.1:{port}")
        || host == format!("[::1]:{port}")
}

fn is_plain_loopback_host(origins: &Origins, host: &str) -> bool {
    if !origins.loopback() {
        return false;
    }
    if is_loopback_host(origins, host) {
        return true;
    }
    // Browser Host/Origin omit the port for HTTP on port 80.
    if origins.addr.port() != 80 {
        return false;
    }
    let host = host.to_ascii_lowercase();
    host == origins.addr.ip().to_string()
        || matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]")
}

fn local_browser_request(
    head: &Head,
    origins: &Origins,
    ends: Option<(SocketAddr, SocketAddr)>,
) -> bool {
    !head.proxied
        && head
            .host
            .is_some_and(|host| is_plain_loopback_host(origins, host))
        && head.origin.is_none_or(|origin| {
            plain_browser_host(origin).is_some_and(|host| is_plain_loopback_host(origins, host))
        })
        && ends.is_some_and(|(local, peer)| {
            local == origins.addr
                && cfg!(target_os = "linux")
                && super::peer::tcp_socket(peer, local)
                    .is_some_and(|(uid, inode)| uid == crate::ipc::uid() && inode != 0)
        })
}

pub const NO_LISTENER: &str = "this daemon has no TCP listener: turn on remote access in \
                                Settings or with `perch remote on`, or set [server] listen = \
                                \"127.0.0.1:7878\" and run `perch serve`";

/// The QR code of `text` for clients that draw it: `size` modules per side and
/// one `1` (dark) or `0` per module, row by row, without the quiet zone.
fn qr_modules(text: &str) -> Value {
    match qrcode::QrCode::new(text.as_bytes()) {
        Ok(code) => {
            let modules: String = code
                .to_colors()
                .iter()
                .map(|color| match color {
                    qrcode::Color::Dark => '1',
                    qrcode::Color::Light => '0',
                })
                .collect();
            json!({"size": code.width(), "modules": modules})
        }
        Err(_) => Value::Null,
    }
}

#[derive(Debug)]
enum Redeem {
    RateLimited,
    BadCode,
    Burned,
    Failed,
}

fn check_label(label: &str) -> Result<()> {
    ensure!(
        !label.trim().is_empty()
            && label.len() <= MAX_LABEL
            && !label.chars().any(char::is_control),
        "device label must be 1-{MAX_LABEL} printable characters"
    );
    Ok(())
}

pub fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        409 => "Conflict",
        411 => "Length Required",
        413 => "Content Too Large",
        429 => "Too Many Requests",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    }
}

pub fn reject_message(reject: Reject) -> &'static str {
    match reject {
        Reject::MissingOrInvalidToken => "missing or invalid device token",
        Reject::BadOrigin => "origin not allowed",
        Reject::BadHost => "host not allowed",
        Reject::InsufficientScope => "view-only device",
    }
}

fn reject_http(stream: &TcpStream, reject: Reject) -> Result<()> {
    respond(
        stream,
        reject.status(),
        &json!({"error": reject_message(reject)}),
    )
}

pub(super) fn respond(stream: &TcpStream, status: u16, body: &Value) -> Result<()> {
    respond_with(stream, status, &[], body)
}

fn respond_with(mut stream: &TcpStream, status: u16, extra: &[String], body: &Value) -> Result<()> {
    let body = body.to_string();
    let mut response = format!(
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
         Cache-Control: no-store\r\nConnection: close\r\n",
        reason(status),
        body.len()
    );
    for header in extra {
        response.push_str(header);
        response.push_str("\r\n");
    }
    response.push_str("\r\n");
    response.push_str(&body);
    stream.write_all(response.as_bytes())?;
    stream.flush()?;
    Ok(())
}

/// What a client message needs from its token's scope.
pub fn access(message: &ClientMsg) -> Access {
    match message {
        ClientMsg::Hello { .. }
        | ClientMsg::Subscribe { .. }
        | ClientMsg::Unsubscribe { .. }
        | ClientMsg::AgentSubscribe { .. }
        | ClientMsg::AgentUnsubscribe { .. }
        | ClientMsg::ScheduleSubscribe => Access::Read,
        // Token history is read-only, like the plan usage every client sees
        // (#220); a scan is a command.
        ClientMsg::Request {
            req: crate::proto::Request::UsageHistory { .. },
            ..
        } => Access::Read,
        ClientMsg::Input { .. } => Access::Input,
        // Focus moves the server's focus and claims pane sizes; acks clear rings
        // for everyone. Like resize, config, commands and requests they mutate state.
        ClientMsg::WatcherSubscribe
        | ClientMsg::ResizeReport(_)
        | ClientMsg::Focus { .. }
        | ClientMsg::AckRing { .. }
        | ClientMsg::Cmd { .. }
        | ClientMsg::Request { .. }
        | ClientMsg::ConfigSet { .. } => Access::Command,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn view_devices_cannot_install_dictation() {
        use crate::proto::Request;
        for req in [
            Request::DictationSetup,
            Request::DictationInstall {
                model: "tiny".into(),
                confirm: None,
            },
            Request::DictationCancel,
            Request::DictationRemove {
                model: "tiny".into(),
            },
        ] {
            let message = ClientMsg::Request { id: 1, req };
            assert!(Scope::View.check(access(&message)).is_err());
            assert!(Scope::Full.check(access(&message)).is_ok());
        }
    }

    #[test]
    fn answering_an_agent_needs_the_command_scope() {
        let answer = ClientMsg::Cmd {
            id: 1,
            command: crate::proto::Command::AgentAnswer {
                pane: 1,
                request_id: "req".into(),
                tool_use_id: None,
                decision: crate::proto::AgentDecision::Always,
                suggestion: Some(0),
                message: None,
                full_view: false,
            },
        };
        assert_eq!(access(&answer), Access::Command);
        assert!(Scope::View.check(access(&answer)).is_err());
        assert!(Scope::Full.check(access(&answer)).is_ok());
    }

    #[test]
    fn view_devices_watch_schedules_but_do_not_change_them() {
        use crate::proto::{Command, Request, ScheduleSpec};
        let watch = ClientMsg::ScheduleSubscribe;
        assert!(Scope::View.check(access(&watch)).is_ok());
        let spec = ScheduleSpec {
            id: None,
            once: None,
            thread: None,
            name: "n".into(),
            cron: "0 9 * * *".into(),
            preset: "p".into(),
            prompt: "x".into(),
            cwd: "/".into(),
            enabled: true,
            rev: 0,
        };
        for request in [
            Request::ScheduleList,
            Request::ScheduleSave { schedule: spec },
            Request::ScheduleDelete { id: 1, rev: None },
            Request::ScheduleRun {
                id: 1,
                rev: Some(1),
            },
            Request::ScheduleEnable {
                id: 1,
                enabled: false,
                rev: 1,
            },
        ] {
            let msg = ClientMsg::Request {
                id: 1,
                req: request,
            };
            assert!(Scope::View.check(access(&msg)).is_err());
            assert!(Scope::Full.check(access(&msg)).is_ok());
        }
        let resume = ClientMsg::Cmd {
            id: 1,
            command: Command::AgentResume { pane: 1 },
        };
        assert!(Scope::View.check(access(&resume)).is_err());
    }

    #[test]
    fn loopback_browser_host_accepts_the_implicit_http_port() {
        let origins = Origins::new(
            "127.0.0.1:80".parse().unwrap(),
            Some("http://localhost"),
            &[],
        )
        .unwrap();
        assert!(origins.alternate_loopback());
        assert!(is_plain_loopback_host(&origins, "127.0.0.1"));
        assert!(is_plain_loopback_host(&origins, "localhost"));
        assert!(!is_plain_loopback_host(&origins, "localhost:443"));
    }

    #[test]
    fn reapplying_the_same_listener_preserves_revocable_local_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let remote =
            Remote::open(&ServerConfig::default(), &dir.path().join("devices.toml")).unwrap();
        let addr = "127.0.0.1:4321".parse().unwrap();
        remote
            .set_listener(Some((addr, Some("https://public.example"))))
            .unwrap();
        let link = remote.issue(Scope::Full, None).unwrap();
        let (_, device) = remote
            .redeem(link["code"].as_str().unwrap(), None, true, true)
            .unwrap();
        remote
            .set_listener(Some((addr, Some("https://new.example"))))
            .unwrap();
        assert!(remote.active(&device.id));
        assert!(!remote.persistent_device(&device.id));
        assert_eq!(remote.revoke(&device.id).unwrap(), Some(device.id));
    }

    #[test]
    fn listen_accepts_only_loopback_addresses() {
        assert_eq!(
            parse_listen("127.0.0.1:7878").unwrap(),
            "127.0.0.1:7878".parse().unwrap()
        );
        assert!(parse_listen("[::1]:7878").is_ok());
        for bad in [
            "0.0.0.0:7878",
            "[::]:7878",
            "192.168.1.20:7878",
            "100.64.0.1:7878",
            "localhost:7878",
            "7878",
        ] {
            assert!(parse_listen(bad).is_err(), "{bad} must be refused");
        }
        let error = parse_listen("0.0.0.0:7878").unwrap_err().to_string();
        assert!(error.contains("loopback"), "{error}");
    }

    #[test]
    fn a_non_loopback_listen_needs_the_opt_in() {
        for listen in ["0.0.0.0:7878", "[::]:7878", "192.168.1.20:7878"] {
            assert!(parse_listen(listen).is_err(), "{listen} needs the opt-in");
            assert!(parse_listen_with(listen, false).is_err(), "{listen}");
            assert_eq!(
                parse_listen_with(listen, true).unwrap(),
                listen.parse().unwrap()
            );
        }
        // The opt-in widens nothing else: junk is still junk.
        assert!(parse_listen_with("localhost:7878", true).is_err());
        assert!(parse_listen_with("7878", true).is_err());
    }

    #[test]
    fn a_non_loopback_listener_has_no_local_browser() {
        let origins = Origins::new(
            "0.0.0.0:7878".parse().unwrap(),
            Some("http://localhost:7878"),
            &[],
        )
        .unwrap();
        assert!(!origins.alternate_loopback());
        for host in ["localhost:7878", "127.0.0.1:7878", "0.0.0.0:7878"] {
            assert!(!is_loopback_host(&origins, host), "{host}");
            assert!(!is_plain_loopback_host(&origins, host), "{host}");
        }
        // Port 80 would otherwise let a browser omit the port.
        let origins =
            Origins::new("0.0.0.0:80".parse().unwrap(), Some("http://localhost"), &[]).unwrap();
        assert!(!origins.alternate_loopback());
        assert!(!is_plain_loopback_host(&origins, "localhost"));
        // A loopback listener behind the same public URL still has one.
        let origins = Origins::new(
            "127.0.0.1:7878".parse().unwrap(),
            Some("http://localhost:7878"),
            &[],
        )
        .unwrap();
        assert!(origins.alternate_loopback());
    }

    #[test]
    fn view_scope_allows_only_reads() {
        let input = ClientMsg::Input {
            pane: 1,
            bytes: b"x".to_vec(),
        };
        let subscribe = ClientMsg::Subscribe { panes: vec![] };
        let ack = ClientMsg::AckRing {
            pane: 1,
            dismiss: false,
        };
        assert!(Scope::View.check(access(&subscribe)).is_ok());
        assert_eq!(
            Scope::View.check(access(&input)),
            Err(Reject::InsufficientScope)
        );
        assert_eq!(
            Scope::View.check(access(&ack)),
            Err(Reject::InsufficientScope)
        );
        assert!(Scope::Full.check(access(&input)).is_ok());
    }

    #[test]
    fn repeated_credential_headers_are_rejected() {
        assert!(matches!(
            Head::from_pairs([("Host", "a"), ("host", "b")]),
            Err(Reject::BadHost)
        ));
        assert!(matches!(
            Head::from_pairs([("Origin", "a"), ("Origin", "b")]),
            Err(Reject::BadOrigin)
        ));
    }
}
