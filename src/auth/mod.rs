//! Pairing, device credentials and request checks for the remote listener.

use std::collections::VecDeque;
use std::fs::{self, DirBuilder, Permissions};
use std::io::{self, Write};
use std::net::Ipv6Addr;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tempfile::NamedTempFile;

const CODE_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH: usize = 8;
const CODE_TTL: Duration = Duration::from_secs(5 * 60);
/// Wrong guesses that invalidate the outstanding code.
const MAX_CODE_MISSES: u32 = 5;
/// A brute-force backstop across codes. It only limits misses: a correct code
/// is always accepted.
const MAX_FAILURES: usize = 30;
const FAILURE_WINDOW: Duration = Duration::from_secs(60);
pub const ERR_RATE_LIMIT: &str = "pairing rate limit exceeded";
pub const ERR_BAD_CODE: &str = "invalid or expired pairing code";
pub const ERR_BURNED: &str =
    "pairing code invalidated after too many wrong attempts; issue a new one";
const TOKEN_BYTES: usize = 32;
/// How long a browser device may go unused before the daemon refuses its
/// token (#180). Every authenticated request counts as use, and the served
/// app renews its cookie for the same span, so a device in use stays paired.
pub const BROWSER_IDLE_SECS: u64 = 30 * 24 * 60 * 60;
/// How far the wall clock may drift from the monotonic one between two
/// sweeps before the daemon stops trusting it until the next sweep (#180).
/// A suspend looks the same as a jump, so trust only lapses for one interval.
const CLOCK_SLACK_SECS: u64 = 60 * 60;
/// A clock this far past the newest use or pairing on file is more likely
/// wrong than a year nobody touched perch.
const MAX_DOWNTIME_SECS: u64 = 365 * 24 * 60 * 60;
const TOKEN_LENGTH: usize = 43;

// The public entry points are unused by the binary until step 7 wires the listener.
#[allow(dead_code)]
pub trait Clock {
    fn monotonic(&self) -> Instant;
    fn unix_seconds(&self) -> u64;
}

#[allow(dead_code)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn monotonic(&self) -> Instant {
        Instant::now()
    }

    fn unix_seconds(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Full,
    View,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum Access {
    Read,
    Input,
    Command,
}

impl Scope {
    /// Classify any request that can mutate daemon state as a command.
    #[allow(dead_code)]
    pub fn check(self, access: Access) -> Result<(), Reject> {
        if self == Self::Full || access == Access::Read {
            Ok(())
        } else {
            Err(Reject::InsufficientScope)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Device {
    pub id: String,
    pub label: String,
    pub scope: Scope,
    /// Seconds since the Unix epoch.
    pub created: u64,
    /// Seconds since the Unix epoch, once the device has authenticated.
    pub last_used: Option<u64>,
}

#[derive(Clone, Serialize, Deserialize)]
struct StoredDevice {
    #[serde(flatten)]
    device: Device,
    token_hash: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    desktop: bool,
    /// Paired through the served web app, so the token lives only in a
    /// cookie: it stops working after [`BROWSER_IDLE_SECS`] without use.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    browser: bool,
}

/// The outcome of a browser asking to extend its pairing.
#[derive(Debug, PartialEq, Eq)]
pub enum Renewal {
    Renewed(Device),
    /// The token belonged to a browser device that went unused too long.
    /// With an ID the record is gone and the daemon must drop the device the
    /// way it drops a revoked one (see [`PairingStore::take_expired`]).
    Expired,
    Unknown,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct DeviceFile {
    devices: Vec<StoredDevice>,
}

struct Pairing {
    code: [u8; CODE_LENGTH],
    expires: Instant,
    scope: Scope,
    /// Wrong guesses while this code was outstanding.
    misses: u32,
}

/// A daemon-owned store. Route all operations for a file through a single instance.
#[allow(dead_code)]
pub struct PairingStore<C = SystemClock> {
    path: PathBuf,
    file: DeviceFile,
    local: Vec<StoredDevice>,
    desktop_sessions: Vec<StoredDevice>,
    clock: C,
    pending: Option<Pairing>,
    failures: VecDeque<Instant>,
    /// Wall and monotonic time at the last sweep (or the store's opening):
    /// a clock that jumped since must not delete devices or date their use.
    anchor: (u64, Instant),
    /// Browser devices removed on expiry that the daemon has not dropped yet.
    expired: Vec<String>,
}

impl PairingStore {
    #[allow(dead_code)]
    pub fn open(path: impl Into<PathBuf>) -> Result<Self> {
        Self::with_clock(path, SystemClock)
    }
}

#[allow(dead_code)]
impl<C: Clock> PairingStore<C> {
    pub fn with_clock(path: impl Into<PathBuf>, clock: C) -> Result<Self> {
        let path = path.into();
        let file: DeviceFile = match fs::read_to_string(&path) {
            Ok(content) => toml::from_str(&content).context("parse device file")?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => DeviceFile::default(),
            Err(error) => return Err(error).context("read device file"),
        };
        ensure!(
            file.devices
                .iter()
                .all(|stored| valid_token(&stored.token_hash)),
            "invalid token hash in device file"
        );
        let anchor = (clock.unix_seconds(), clock.monotonic());
        Ok(Self {
            path,
            file,
            local: Vec::new(),
            desktop_sessions: Vec::new(),
            clock,
            pending: None,
            failures: VecDeque::new(),
            anchor,
            expired: Vec::new(),
        })
    }

    /// Issue a new code, replacing any outstanding code. The issuer chooses the scope.
    pub fn issue(&mut self, scope: Scope) -> Result<String> {
        let code = random_bytes::<CODE_LENGTH>()?.map(|byte| CODE_ALPHABET[usize::from(byte & 31)]);
        self.pending = Some(Pairing {
            code,
            expires: self.clock.monotonic() + CODE_TTL,
            scope,
            misses: 0,
        });
        Ok(String::from_utf8(code.to_vec()).expect("pairing alphabet is ASCII"))
    }

    /// Drop the outstanding code, if any.
    pub fn cancel(&mut self) {
        self.pending = None;
    }

    /// Check a guess against the outstanding code, without using it up. Each
    /// code allows `MAX_CODE_MISSES` wrong guesses, then stays invalid until a
    /// new one is issued, so junk requests cost one reissue rather than
    /// locking pairing out. Without `burn`, wrong guesses only count against
    /// the rate limit, which never refuses the right code.
    fn check_code(&mut self, code: &str, burn: bool) -> Result<Scope> {
        let now = self.clock.monotonic();
        while self
            .failures
            .front()
            .is_some_and(|failure| now - *failure >= FAILURE_WINDOW)
        {
            self.failures.pop_front();
        }
        let live = self
            .pending
            .as_mut()
            .filter(|pairing| now < pairing.expires);
        let burned = live
            .as_ref()
            .is_some_and(|pairing| burn && pairing.misses >= MAX_CODE_MISSES);
        let matches = live
            .as_ref()
            .is_some_and(|pairing| bool::from(code.as_bytes().ct_eq(&pairing.code)));
        if burned {
            anyhow::bail!(ERR_BURNED);
        }
        let Some(pairing) = live.filter(|_| matches) else {
            if self.failures.len() >= MAX_FAILURES {
                anyhow::bail!(ERR_RATE_LIMIT);
            }
            self.failures.push_back(now);
            if let Some(pairing) = self
                .pending
                .as_mut()
                .filter(|pairing| burn && now < pairing.expires)
            {
                pairing.misses += 1;
                if pairing.misses >= MAX_CODE_MISSES {
                    anyhow::bail!(ERR_BURNED);
                }
            }
            anyhow::bail!(ERR_BAD_CODE);
        };
        Ok(pairing.scope)
    }

    /// Redeem the outstanding code for a new device and its token.
    pub fn redeem(&mut self, code: &str, label: &str) -> Result<String> {
        self.redeem_device(code, label).map(|(token, _)| token)
    }

    /// Use the outstanding code up without creating a device yet: the OAuth
    /// flow of the remote connector (#39) mints one when the client comes back
    /// for its token. Wrong guesses don't burn the code: the consent page is
    /// public, and behind a proxy every peer looks the same, so burning would
    /// let anyone lock sign-in out. A 40-bit code with the global rate limit
    /// still holds against guessing.
    pub fn spend(&mut self, code: &str) -> Result<()> {
        self.check_code(code, false)?;
        self.pending = None;
        Ok(())
    }

    /// Store a new device and return its token, which is not kept.
    pub fn mint(&mut self, label: &str, scope: Scope) -> Result<(String, Device)> {
        let (token, stored) = self.new_device(label, scope)?;
        let device = stored.device.clone();
        let mut file = self.file.clone();
        file.devices.push(stored);
        self.replace_file(file)?;
        Ok((token, device))
    }

    /// The local browser uses the same outstanding code but gets a session
    /// that lives only in this listener's memory.
    pub fn redeem_local(&mut self, code: &str, label: &str) -> Result<(String, Device)> {
        let scope = self.check_code(code, true)?;
        let (token, stored) = self.new_device(label, scope)?;
        let device = stored.device.clone();
        self.local.push(stored);
        self.pending = None;
        Ok((token, device))
    }

    fn new_device(&self, label: &str, scope: Scope) -> Result<(String, StoredDevice)> {
        let token = URL_SAFE_NO_PAD.encode(random_bytes::<TOKEN_BYTES>()?);
        let id = URL_SAFE_NO_PAD.encode(random_bytes::<16>()?);
        let stored = StoredDevice {
            device: Device {
                id,
                label: label.to_owned(),
                scope,
                created: self.clock.unix_seconds(),
                last_used: None,
            },
            token_hash: hash_token(&token),
            desktop: false,
            browser: false,
        };
        Ok((token, stored))
    }

    /// Mint a desktop credential over the control socket. Only the exact
    /// existing desktop device may renew, so deletion wins against renewal.
    pub fn desktop_login(&mut self, id: Option<&str>) -> Result<Option<(String, Device)>> {
        let (token, mut fresh) = self.new_device("perch desktop", Scope::Full)?;
        if let Some(id) = id {
            let Some(stored) = self
                .file
                .devices
                .iter()
                .find(|stored| stored.desktop && stored.device.id == id)
            else {
                return Ok(None);
            };
            fresh.device = stored.device.clone();
        } else {
            // Reserve the ID on disk without persisting the live credential.
            // The authorized device can renew from Unix IPC after a restart.
            let (_, mut record) = self.new_device("perch desktop", Scope::Full)?;
            record.device = fresh.device.clone();
            record.desktop = true;
            let mut file = self.file.clone();
            file.devices.push(record);
            self.replace_file(file)?;
        }
        self.desktop_sessions
            .retain(|stored| stored.device.id != fresh.device.id);
        self.desktop_sessions.push(fresh.clone());
        Ok(Some((token, fresh.device)))
    }

    /// This lookup is separate from bearer and public browser authentication.
    pub fn verify_local(&mut self, token: &str) -> Option<Device> {
        if !valid_token(token) {
            return None;
        }
        let hash = hash_token(token);
        let mut matched = None;
        for stored in self.local.iter_mut().chain(&mut self.desktop_sessions) {
            if bool::from(hash.as_bytes().ct_eq(stored.token_hash.as_bytes())) {
                matched = Some(&mut stored.device);
            }
        }
        let device = matched?;
        device.last_used = Some(self.clock.unix_seconds().max(device.created));
        Some(device.clone())
    }

    pub fn persistent_device(&self, id: &str) -> bool {
        self.file
            .devices
            .iter()
            .any(|stored| !stored.desktop && stored.device.id == id)
    }

    pub fn clear_local(&mut self) {
        self.local.clear();
        self.desktop_sessions.clear();
    }

    pub fn redeem_device(&mut self, code: &str, label: &str) -> Result<(String, Device)> {
        let scope = self.check_code(code, true)?;
        let result = self.mint(label, scope)?;
        self.pending = None;
        Ok(result)
    }

    /// Like [`Self::redeem_device`], for the served web app: the device gets
    /// the idle expiry of a cookie credential.
    pub fn redeem_browser(&mut self, code: &str, label: &str) -> Result<(String, Device)> {
        let scope = self.check_code(code, true)?;
        let (token, mut stored) = self.new_device(label, scope)?;
        stored.browser = true;
        let device = stored.device.clone();
        let mut file = self.file.clone();
        file.devices.push(stored);
        self.replace_file(file)?;
        self.pending = None;
        Ok((token, device))
    }

    /// Validate the token and persist `last_used`. A failed write rejects authentication.
    pub fn verify(&mut self, token: &str) -> Option<Device> {
        match self.touch(token, false) {
            Renewal::Renewed(device) => Some(device),
            Renewal::Expired | Renewal::Unknown => None,
        }
    }

    /// The served app presented `token` in its cookie and wants it kept: the
    /// same check as [`Self::verify`], and the device counts as a browser from
    /// now on, so it gets the idle expiry even if it was paired before #180.
    pub fn renew_browser(&mut self, token: &str) -> Renewal {
        self.touch(token, true)
    }

    fn touch(&mut self, token: &str, browser: bool) -> Renewal {
        if !valid_token(token) {
            return Renewal::Unknown;
        }
        let hash = hash_token(token);
        let mut matched = None;
        for (index, stored) in self.file.devices.iter().enumerate() {
            if !stored.desktop && bool::from(hash.as_bytes().ct_eq(stored.token_hash.as_bytes())) {
                matched = Some(index);
            }
        }
        let Some(index) = matched else {
            return Renewal::Unknown;
        };
        let now = self.clock.unix_seconds();
        let trusted = self.clock_trusted(now);
        let stored = &self.file.devices[index];
        if stored.browser && idle_expired(&stored.device, now) {
            // Refused either way; removed only when the clock can be trusted.
            if trusted {
                let id = stored.device.id.clone();
                let mut file = self.file.clone();
                file.devices.remove(index);
                if self.replace_file(file).is_ok() {
                    self.expired.push(id);
                }
            }
            return Renewal::Expired;
        }
        let timestamp = now.max(stored.device.created);
        // A jumped clock dates no use: a future `last_used` would exempt the
        // device from the idle limit.
        let stale = trusted
            && stored
                .device
                .last_used
                .is_none_or(|last_used| timestamp > last_used);
        if stale || (browser && !stored.browser) {
            let mut file = self.file.clone();
            if stale {
                file.devices[index].device.last_used = Some(timestamp);
            }
            file.devices[index].browser |= browser;
            if self.replace_file(file).is_err() {
                return Renewal::Unknown;
            }
        }
        Renewal::Renewed(self.file.devices[index].device.clone())
    }

    /// Whether the wall clock is believable enough to delete devices or date
    /// their use by it: it kept pace with the monotonic clock since the last
    /// sweep, and it isn't implausibly far past the newest use or pairing on
    /// file. A jumped clock still refuses idle tokens; it never deletes them.
    fn clock_trusted(&self, now: u64) -> bool {
        let (wall, mono) = self.anchor;
        let elapsed = self.clock.monotonic().saturating_duration_since(mono);
        let expected = wall.saturating_add(elapsed.as_secs());
        let newest = self
            .file
            .devices
            .iter()
            .map(|stored| {
                stored
                    .device
                    .last_used
                    .unwrap_or(0)
                    .max(stored.device.created)
            })
            .max();
        now.abs_diff(expected) <= CLOCK_SLACK_SECS
            && newest.is_none_or(|newest| now <= newest.saturating_add(MAX_DOWNTIME_SECS))
    }

    /// The daemon's periodic pass (#180). Devices with a connection open
    /// (`attached`) are in use, so their `last_used` moves on. Browser devices
    /// idle past the limit with none are removed, when the clock is trusted.
    /// Returns every device removed since the last call, these and the ones
    /// [`Self::verify`] found expired, so the caller drops each like a revoked
    /// one: its connections, previews and push subscriptions.
    pub fn sweep(&mut self, attached: &[String]) -> Vec<String> {
        let now = self.clock.unix_seconds();
        let trusted = self.clock_trusted(now);
        // The next check measures from here, so a suspend or a jump costs one
        // interval of trust, not the rest of the run.
        self.anchor = (now, self.clock.monotonic());
        if trusted {
            let mut file = self.file.clone();
            let mut changed = false;
            for stored in &mut file.devices {
                if stored.desktop || !attached.contains(&stored.device.id) {
                    continue;
                }
                let timestamp = now.max(stored.device.created);
                if stored.device.last_used.is_none_or(|last| timestamp > last) {
                    stored.device.last_used = Some(timestamp);
                    changed = true;
                }
            }
            let before = file.devices.len();
            let mut gone = Vec::new();
            file.devices.retain(|stored| {
                let idle = stored.browser
                    && !attached.contains(&stored.device.id)
                    && idle_expired(&stored.device, now);
                if idle {
                    gone.push(stored.device.id.clone());
                }
                !idle
            });
            if (changed || file.devices.len() != before) && self.replace_file(file).is_ok() {
                self.expired.extend(gone);
            }
        }
        self.take_expired()
    }

    /// Devices removed on expiry that the daemon still has to drop.
    pub fn take_expired(&mut self) -> Vec<String> {
        std::mem::take(&mut self.expired)
    }

    pub fn list(&self) -> impl Iterator<Item = &Device> {
        self.file
            .devices
            .iter()
            .chain(&self.local)
            .map(|stored| &stored.device)
    }

    /// An exact ID takes precedence. A shared label requires an ID to disambiguate.
    pub fn revoke(&mut self, id_or_label: &str) -> Result<bool> {
        let by_id = self.list().position(|device| device.id == id_or_label);
        let index = if let Some(index) = by_id {
            index
        } else {
            let mut matches = self
                .list()
                .enumerate()
                .filter(|(_, device)| device.label == id_or_label);
            let Some((index, _)) = matches.next() else {
                return Ok(false);
            };
            ensure!(
                matches.next().is_none(),
                "label is ambiguous; use a device ID"
            );
            index
        };

        if index >= self.file.devices.len() {
            self.local.remove(index - self.file.devices.len());
            return Ok(true);
        }
        let mut file = self.file.clone();
        let removed = file.devices.remove(index);
        self.replace_file(file)?;
        if removed.desktop {
            self.desktop_sessions
                .retain(|entry| entry.device.id != removed.device.id);
        }
        Ok(true)
    }
}

impl<C> PairingStore<C> {
    fn replace_file(&mut self, file: DeviceFile) -> Result<()> {
        let content = toml::to_string(&file).context("serialize device file")?;
        let parent = self
            .path
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(parent)?;
        let mut tmp = NamedTempFile::new_in(parent)?;
        tmp.as_file()
            .set_permissions(Permissions::from_mode(0o600))?;
        tmp.write_all(content.as_bytes())?;
        tmp.as_file().sync_all()?;
        tmp.persist(&self.path).context("replace device file")?;
        self.file = file;
        Ok(())
    }
}

fn random_bytes<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).context("get random bytes")?;
    Ok(bytes)
}

fn valid_token(token: &str) -> bool {
    token.len() == TOKEN_LENGTH
        && URL_SAFE_NO_PAD.decode_slice(token, &mut [0; TOKEN_BYTES]) == Ok(TOKEN_BYTES)
}

fn hash_token(token: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(token.as_bytes()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum Reject {
    MissingOrInvalidToken,
    BadOrigin,
    BadHost,
    InsufficientScope,
}

impl Reject {
    #[allow(dead_code)]
    pub fn status(self) -> u16 {
        match self {
            Self::MissingOrInvalidToken => 401,
            Self::BadOrigin | Self::BadHost | Self::InsufficientScope => 403,
        }
    }
}

/// Validate a browser Origin before upgrading. An absent Origin fails here.
#[allow(dead_code)]
pub fn check_origin(
    origin: Option<&str>,
    own_origins: &[String],
    tauri_origins: &[String],
) -> Result<(), Reject> {
    let origin = origin.and_then(parse_origin).ok_or(Reject::BadOrigin)?;
    if own_origins
        .iter()
        .chain(tauri_origins)
        .filter_map(|allowed| parse_origin(allowed))
        .any(|allowed| origin == allowed)
    {
        Ok(())
    } else {
        Err(Reject::BadOrigin)
    }
}

/// Missing Origin is allowed only on the native-client path. Require a verified token
/// from the first `hello` before any other messages. Pass the device obtained by
/// verifying that token here. Cookie and Authorization credentials cannot substitute.
/// When Origin is present, callers must also authenticate the client separately.
#[allow(dead_code)]
pub fn check_hello_origin(
    origin: Option<&str>,
    own_origins: &[String],
    tauri_origins: &[String],
    verified_hello: Option<&Device>,
) -> Result<(), Reject> {
    match origin {
        Some(_) => check_origin(origin, own_origins, tauri_origins),
        None => verified_hello
            .map(|_| ())
            .ok_or(Reject::MissingOrInvalidToken),
    }
}

#[allow(dead_code)]
pub fn check_host(host: Option<&str>, allowlist: &[String]) -> Result<(), Reject> {
    let (host, port) = host.and_then(parse_authority).ok_or(Reject::BadHost)?;
    if allowlist
        .iter()
        .filter_map(|allowed| parse_authority(allowed))
        .any(|(allowed_host, allowed_port)| {
            host == allowed_host && host_ports_match(port, allowed_port)
        })
    {
        Ok(())
    } else {
        Err(Reject::BadHost)
    }
}

fn host_ports_match(port: Option<u16>, allowed: Option<u16>) -> bool {
    // Host has no scheme. An omitted port can be either HTTP or HTTPS's default.
    match (port, allowed) {
        (None, Some(80 | 443)) | (Some(80 | 443), None) => true,
        _ => port == allowed,
    }
}

fn parse_origin(origin: &str) -> Option<(String, String, Option<u16>)> {
    let (scheme, authority) = origin.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "http" => Some(80),
        "https" => Some(443),
        "tauri" => None,
        _ => return None,
    };
    let (host, port) = parse_authority(authority)?;
    Some((
        scheme,
        host,
        port.filter(|port| Some(*port) != default_port),
    ))
}

fn parse_authority(authority: &str) -> Option<(String, Option<u16>)> {
    let (host, port) = if let Some(ipv6) = authority.strip_prefix('[') {
        let (address, suffix) = ipv6.split_once(']')?;
        let address: Ipv6Addr = address.parse().ok()?;
        let port = if suffix.is_empty() {
            None
        } else {
            Some(suffix.strip_prefix(':')?)
        };
        (format!("[{address}]"), port)
    } else {
        let (host, port) = match authority.split_once(':') {
            Some((host, port)) => (host, Some(port)),
            None => (authority, None),
        };
        let valid_label = |label: &str| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        };
        let dns_name = host.strip_suffix('.').unwrap_or(host);
        if dns_name.len() > 253 || !dns_name.split('.').all(valid_label) {
            return None;
        }
        (host.to_ascii_lowercase(), port)
    };
    let port = match port {
        Some(port) if !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit()) => {
            Some(port.parse().ok()?)
        }
        Some(_) => return None,
        None => None,
    };
    Some((host, port))
}

fn idle_expired(device: &Device, now: u64) -> bool {
    let last = device
        .last_used
        .unwrap_or(device.created)
        .max(device.created);
    now.saturating_sub(last) > BROWSER_IDLE_SECS
}

#[allow(dead_code)]
pub fn bearer_token(header: &str) -> Option<&str> {
    let (scheme, token) = header.trim_matches([' ', '\t']).split_once(' ')?;
    let token = token.trim_start_matches(' ');
    (scheme.eq_ignore_ascii_case("bearer") && valid_token(token)).then_some(token)
}

/// Read a named credential from Cookie. Set-Cookie must use HttpOnly and SameSite=Strict.
#[allow(dead_code)]
pub fn cookie_token<'a>(header: &'a str, name: &str) -> Option<&'a str> {
    let mut token = None;
    for (key, value) in header
        .split(';')
        .filter_map(|pair| pair.trim_matches([' ', '\t']).split_once('='))
    {
        if key == name && token.replace(value).is_some() {
            return None;
        }
    }
    token.filter(|value| valid_token(value))
}

/// Read credentials from headers. Authorization takes precedence over Cookie.
#[allow(dead_code)]
pub fn request_token<'a>(
    authorization: Option<&'a str>,
    cookie: Option<&'a str>,
    cookie_name: &str,
) -> Option<&'a str> {
    match authorization {
        Some(header) => bearer_token(header),
        None => cookie.and_then(|header| cookie_token(header, cookie_name)),
    }
}

#[cfg(test)]
mod tests;
