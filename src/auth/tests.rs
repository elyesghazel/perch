use std::cell::Cell;
use std::rc::Rc;

use tungstenite::http::{Request, header};

use super::*;

const START_TIME: u64 = 1_800_000_000;

#[derive(Clone)]
struct TestClock {
    start: Instant,
    elapsed: Rc<Cell<Duration>>,
    /// A jump of the wall clock alone, as when the system time is set.
    jump: Rc<Cell<i64>>,
}

impl TestClock {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            elapsed: Rc::new(Cell::new(Duration::ZERO)),
            jump: Rc::new(Cell::new(0)),
        }
    }

    fn advance(&self, duration: Duration) {
        self.elapsed.set(self.elapsed.get() + duration);
    }
}

impl Clock for TestClock {
    fn monotonic(&self) -> Instant {
        self.start + self.elapsed.get()
    }

    fn unix_seconds(&self) -> u64 {
        (START_TIME + self.elapsed.get().as_secs()).saturating_add_signed(self.jump.get())
    }
}

fn store() -> (tempfile::TempDir, TestClock, PairingStore<TestClock>) {
    let dir = tempfile::tempdir().unwrap();
    let clock = TestClock::new();
    let store = PairingStore::with_clock(dir.path().join("devices.toml"), clock.clone()).unwrap();
    (dir, clock, store)
}

#[test]
fn code_has_40_bits_and_can_only_be_redeemed_once() {
    let (_dir, clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    assert_eq!(code.len(), 8);
    assert!(code.bytes().all(|byte| CODE_ALPHABET.contains(&byte)));
    clock.advance(Duration::from_secs(299));
    let token = store.redeem(&code, "desk").unwrap();
    assert_eq!(URL_SAFE_NO_PAD.decode(&token).unwrap().len(), 32);
    assert_eq!(store.verify(&token).unwrap().scope, Scope::Full);
    assert!(store.redeem(&code, "second").is_err());
    assert_eq!(store.list().count(), 1);
}

#[test]
fn code_expires_at_five_minutes() {
    let (_dir, clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    clock.advance(Duration::from_secs(300));
    assert!(store.redeem(&code, "expired").is_err());
    assert_eq!(store.list().count(), 0);
}

#[test]
fn issuing_a_code_replaces_the_pending_code_and_sets_scope() {
    let (_dir, _clock, mut store) = store();
    let old = store.issue(Scope::Full).unwrap();
    let new = store.issue(Scope::View).unwrap();
    assert!(store.redeem(&old, "old").is_err());
    let token = store.redeem(&new, "new").unwrap();
    assert_eq!(store.verify(&token).unwrap().scope, Scope::View);
}

fn redeem_error(store: &mut PairingStore<TestClock>, code: &str) -> String {
    store.redeem(code, "guess").unwrap_err().to_string()
}

#[test]
fn five_wrong_guesses_burn_the_code_until_a_new_one_is_issued() {
    let (_dir, _clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    for _ in 0..4 {
        assert_eq!(redeem_error(&mut store, "00000000"), ERR_BAD_CODE);
    }
    assert_eq!(redeem_error(&mut store, "00000000"), ERR_BURNED);
    // The right code no longer works either, and the user is told why.
    assert_eq!(redeem_error(&mut store, &code), ERR_BURNED);
    assert_eq!(store.list().count(), 0);

    let code = store.issue(Scope::Full).unwrap();
    assert!(store.redeem(&code, "desk").is_ok());
}

#[test]
fn misses_count_per_code() {
    let (_dir, _clock, mut store) = store();
    store.issue(Scope::Full).unwrap();
    for _ in 0..4 {
        assert_eq!(redeem_error(&mut store, "00000000"), ERR_BAD_CODE);
    }
    // A reissued code starts with a clean slate.
    let code = store.issue(Scope::Full).unwrap();
    for _ in 0..4 {
        assert_eq!(redeem_error(&mut store, "00000000"), ERR_BAD_CODE);
    }
    assert!(store.redeem(&code, "desk").is_ok());
}

#[test]
fn correct_code_works_after_unrelated_junk_attempts() {
    let (_dir, _clock, mut store) = store();
    // Junk while no code is outstanding fills the global backstop.
    for _ in 0..MAX_FAILURES {
        assert_eq!(redeem_error(&mut store, "00000000"), ERR_BAD_CODE);
    }
    assert_eq!(redeem_error(&mut store, "00000000"), ERR_RATE_LIMIT);
    let code = store.issue(Scope::Full).unwrap();
    assert_eq!(redeem_error(&mut store, "00000000"), ERR_RATE_LIMIT);
    // The backstop only limits misses: the correct code still pairs.
    let token = store.redeem(&code, "desk").unwrap();
    assert!(store.verify(&token).is_some());
}

#[test]
fn older_failures_leave_the_backstop_window() {
    let (_dir, clock, mut store) = store();
    for _ in 0..MAX_FAILURES {
        assert_eq!(redeem_error(&mut store, "00000000"), ERR_BAD_CODE);
    }
    clock.advance(Duration::from_secs(59));
    assert_eq!(redeem_error(&mut store, "00000000"), ERR_RATE_LIMIT);
    clock.advance(Duration::from_secs(1));
    assert_eq!(redeem_error(&mut store, "00000000"), ERR_BAD_CODE);
}

#[test]
fn disk_contains_hash_and_metadata_and_persists_last_used() {
    let (dir, clock, mut store) = store();
    let path = dir.path().join("devices.toml");
    let code = store.issue(Scope::View).unwrap();
    let token = store.redeem(&code, "phone").unwrap();
    let content = fs::read_to_string(&path).unwrap();
    assert!(!content.contains(&token));
    assert!(content.contains(&URL_SAFE_NO_PAD.encode(Sha256::digest(token.as_bytes()))));
    assert!(content.contains("scope = \"view\""));
    assert_eq!(store.list().next().unwrap().last_used, None);

    let wrong = URL_SAFE_NO_PAD.encode([0; 32]);
    assert!(store.verify(&wrong).is_none());
    assert!(store.verify("bad token").is_none());
    assert_eq!(fs::read_to_string(&path).unwrap(), content);

    drop(store);
    let mut store = PairingStore::with_clock(path.clone(), clock.clone()).unwrap();
    assert!(store.redeem(&code, "replayed").is_err());
    clock.advance(Duration::from_secs(30));
    let device = store.verify(&token).unwrap();
    assert_eq!(device.label, "phone");
    assert_eq!(device.scope, Scope::View);
    assert_eq!(device.created, START_TIME);
    assert_eq!(device.last_used, Some(START_TIME + 30));
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!fs::read_to_string(&path).unwrap().contains(&token));
    let reopened = PairingStore::open(path).unwrap();
    assert_eq!(reopened.list().next(), Some(&device));
}

#[test]
fn local_browser_devices_are_ephemeral_and_never_accepted_as_persistent_tokens() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("devices.toml");
    let mut store = PairingStore::open(&path).unwrap();
    let code = store.issue(Scope::View).unwrap();
    let (token, device) = store.redeem_local(&code, "browser").unwrap();
    assert!(store.redeem(&code, "replay").is_err());
    assert!(store.verify(&token).is_none());
    assert_eq!(store.verify_local(&token).unwrap().scope, Scope::View);
    assert_eq!(store.list().next().unwrap().id, device.id);
    // Persisting other devices must not pick up a local session.
    store.mint("laptop", Scope::Full).unwrap();
    assert!(
        PairingStore::open(&path)
            .unwrap()
            .verify_local(&token)
            .is_none()
    );
    store.clear_local();
    assert!(store.verify_local(&token).is_none());
    assert_eq!(store.list().next().unwrap().label, "laptop");
}

#[test]
fn a_restart_keeps_persisted_devices_and_drops_only_local_sessions() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("devices.toml");
    let mut store = PairingStore::open(&path).unwrap();
    let (kept, device) = store.mint("remote", Scope::Full).unwrap();
    let (revoked, gone) = store.mint("old", Scope::Full).unwrap();
    let code = store.issue(Scope::Full).unwrap();
    let (local, _) = store.redeem_local(&code, "browser").unwrap();
    assert!(store.verify_local(&local).is_some());
    assert!(store.revoke(&gone.id).unwrap());

    // The daemon restarts: a fresh store over the same file.
    let mut store = PairingStore::open(&path).unwrap();
    assert_eq!(store.verify(&kept).unwrap().id, device.id);
    // The local session is gone and is not an expiry: the client tells the
    // two apart by the missing `expired` flag.
    assert!(store.verify_local(&local).is_none());
    assert!(store.verify(&local).is_none());
    assert!(matches!(store.renew_browser(&local), Renewal::Unknown));
    // Revoked and made-up tokens stay refused.
    assert!(store.verify(&revoked).is_none());
    assert!(store.verify_local(&revoked).is_none());
    let unknown = URL_SAFE_NO_PAD.encode([7u8; TOKEN_BYTES]);
    assert!(store.verify(&unknown).is_none());
    assert!(store.verify_local(&unknown).is_none());
    assert!(matches!(store.renew_browser(&unknown), Renewal::Unknown));
}

#[test]
fn desktop_sessions_expire_and_renew_only_their_own_device() {
    let (dir, _, mut store) = store();
    let (phone_token, phone) = store.mint("perch desktop", Scope::Full).unwrap();
    assert!(store.desktop_login(Some(&phone.id)).unwrap().is_none());

    let (initial, desktop) = store.desktop_login(None).unwrap().unwrap();
    assert!(store.verify(&initial).is_none());
    assert!(!store.persistent_device(&desktop.id));
    assert_eq!(store.verify_local(&initial).unwrap().id, desktop.id);
    assert_eq!(store.list().count(), 2);

    let path = dir.path().join("devices.toml");
    let file = fs::read_to_string(&path).unwrap();
    assert!(!file.contains(&hash_token(&initial)));
    let mut store = PairingStore::open(path).unwrap();
    assert!(store.verify_local(&initial).is_none());
    let (renewed, same) = store.desktop_login(Some(&desktop.id)).unwrap().unwrap();
    assert_eq!(same.id, desktop.id);
    assert!(store.verify_local(&renewed).is_some());
    assert!(store.revoke(&desktop.id).unwrap());
    assert!(store.desktop_login(Some(&desktop.id)).unwrap().is_none());
    assert!(store.verify_local(&renewed).is_none());
    assert_eq!(store.verify(&phone_token).unwrap().id, phone.id);
}

#[test]
fn browser_devices_expire_when_idle_and_use_keeps_them() {
    let (dir, clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    let (browser, _) = store.redeem_browser(&code, "phone").unwrap();
    let code = store.issue(Scope::Full).unwrap();
    let native = store.redeem(&code, "laptop").unwrap();

    // Used every few weeks for a year: still paired.
    for _ in 0..20 {
        clock.advance(Duration::from_secs(BROWSER_IDLE_SECS - 60));
        assert!(matches!(store.renew_browser(&browser), Renewal::Renewed(_)));
    }
    // Any authenticated request counts as use, not only renewal.
    clock.advance(Duration::from_secs(BROWSER_IDLE_SECS));
    assert!(store.verify(&browser).is_some());
    let reopened = PairingStore::with_clock(dir.path().join("devices.toml"), clock.clone());
    let mut store = reopened.unwrap();

    // Left alone past the limit: refused, and the record goes, reported once
    // so the daemon drops it like a revoked device.
    clock.advance(Duration::from_secs(BROWSER_IDLE_SECS + 1));
    let id = store
        .list()
        .find(|d| d.label == "phone")
        .unwrap()
        .id
        .clone();
    assert_eq!(store.renew_browser(&browser), Renewal::Expired);
    assert_eq!(store.renew_browser(&browser), Renewal::Unknown);
    assert_eq!(store.take_expired(), [id]);
    assert!(store.take_expired().is_empty());
    assert!(store.verify(&browser).is_none());
    assert_eq!(
        store.list().map(|d| d.label.as_str()).collect::<Vec<_>>(),
        ["laptop"]
    );

    // A token from `perch pair --redeem` never idles out.
    assert!(store.verify(&native).is_some());
}

#[test]
fn the_sweep_keeps_connected_devices_and_drops_idle_ones() {
    let (_dir, clock, mut store) = store();
    let mut pair = |label: &str| {
        let code = store.issue(Scope::Full).unwrap();
        store.redeem_browser(&code, label).unwrap()
    };
    let (_, lost) = pair("lost");
    let (open_token, open) = pair("open");
    let code = store.issue(Scope::Full).unwrap();
    let (_, native) = store.redeem_device(&code, "cli").unwrap();
    let attached = [open.id.clone()];
    // A tab connected for months: each sweep counts the connection as use.
    for _ in 0..6 {
        clock.advance(Duration::from_secs(BROWSER_IDLE_SECS / 2));
        let gone = store.sweep(&attached);
        assert!(gone.iter().all(|id| *id == lost.id), "{gone:?}");
    }
    let ids: Vec<_> = store.list().map(|d| d.id.clone()).collect();
    assert_eq!(ids, [open.id.clone(), native.id.clone()]);
    // Its next reconnect still works, and nothing is left to drop.
    assert!(store.verify(&open_token).is_some());
    assert!(store.sweep(&[]).is_empty());
}

#[test]
fn a_clock_jump_refuses_idle_tokens_but_deletes_nothing() {
    let (dir, clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    let (token, device) = store.redeem_browser(&code, "phone").unwrap();
    clock.advance(Duration::from_secs(60));
    // The system time jumps a year ahead while the daemon runs.
    clock.jump.set(365 * 24 * 60 * 60);
    assert_eq!(store.renew_browser(&token), Renewal::Expired);
    assert!(store.sweep(&[]).is_empty());
    assert!(store.list().any(|d| d.id == device.id));
    // Set right again: the device works as before.
    clock.jump.set(0);
    assert!(matches!(store.renew_browser(&token), Renewal::Renewed(_)));

    // A daemon that starts with the clock far past the newest use on file
    // doesn't trust it either.
    clock.jump.set(2 * 365 * 24 * 60 * 60);
    let mut reopened =
        PairingStore::with_clock(dir.path().join("devices.toml"), clock.clone()).unwrap();
    assert_eq!(reopened.renew_browser(&token), Renewal::Expired);
    assert!(reopened.sweep(&[]).is_empty());
    assert!(reopened.list().any(|d| d.id == device.id));

    // A real month away with a sane clock does end it.
    clock.jump.set(0);
    clock.advance(Duration::from_secs(BROWSER_IDLE_SECS + 1));
    let mut reopened =
        PairingStore::with_clock(dir.path().join("devices.toml"), clock.clone()).unwrap();
    assert_eq!(reopened.sweep(&[]), [device.id]);
}

#[test]
fn trust_comes_back_one_sweep_after_a_suspend() {
    let (_dir, clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    let (lost_token, lost) = store.redeem_browser(&code, "lost").unwrap();
    let code = store.issue(Scope::Full).unwrap();
    let (open_token, open) = store.redeem_browser(&code, "open").unwrap();
    let attached = [open.id.clone()];
    clock.advance(Duration::from_secs(BROWSER_IDLE_SECS - 3600));
    assert!(store.sweep(&attached).is_empty());
    let used =
        |store: &PairingStore<TestClock>| store.list().find(|d| d.id == open.id).unwrap().last_used;
    let before = used(&store);

    // Six hours asleep: the wall clock moves, the monotonic one doesn't.
    clock.jump.set(6 * 3600);
    assert_eq!(store.renew_browser(&lost_token), Renewal::Expired);
    assert!(store.verify(&open_token).is_some());
    assert_eq!(used(&store), before, "an untrusted clock dates no use");
    assert!(
        store.sweep(&attached).is_empty(),
        "nothing deleted on a jump"
    );
    assert_eq!(used(&store), before);
    assert!(store.list().any(|d| d.id == lost.id));

    // One interval later the clock is trusted again and the idle device goes.
    clock.advance(Duration::from_secs(600));
    assert_eq!(store.sweep(&attached), [lost.id]);
    assert!(used(&store) > before);
    assert!(store.verify(&open_token).is_some());
}

#[test]
fn renewal_moves_an_older_cookie_pairing_onto_the_idle_limit() {
    let (_dir, clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    let token = store.redeem(&code, "phone").unwrap();
    assert!(matches!(store.renew_browser(&token), Renewal::Renewed(_)));
    clock.advance(Duration::from_secs(BROWSER_IDLE_SECS + 1));
    assert!(store.verify(&token).is_none());
}

#[test]
fn a_revoked_browser_device_cannot_renew() {
    let (_dir, _clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    let (token, device) = store.redeem_browser(&code, "phone").unwrap();
    assert!(store.revoke(&device.id).unwrap());
    assert_eq!(store.renew_browser(&token), Renewal::Unknown);
    assert_eq!(store.renew_browser("not a token"), Renewal::Unknown);
}

#[test]
fn revoke_by_label_and_id_persists_across_reopen() {
    let (dir, _clock, mut store) = store();
    let phone_code = store.issue(Scope::View).unwrap();
    let phone_token = store.redeem(&phone_code, "phone").unwrap();
    let pc_code = store.issue(Scope::Full).unwrap();
    let pc_token = store.redeem(&pc_code, "pc").unwrap();
    let pc = store.verify(&pc_token).unwrap();
    assert_ne!(phone_token, pc_token);
    assert!(store.revoke("phone").unwrap());
    assert!(store.verify(&phone_token).is_none());
    assert_eq!(store.verify(&pc_token), Some(pc.clone()));
    assert!(store.revoke(&pc.id).unwrap());
    assert!(!store.revoke("missing").unwrap());
    drop(store);

    let mut reopened = PairingStore::open(dir.path().join("devices.toml")).unwrap();
    assert_eq!(reopened.list().count(), 0);
    assert!(reopened.verify(&pc_token).is_none());
    assert!(reopened.verify(&phone_token).is_none());
}

#[test]
fn ambiguous_label_requires_an_id() {
    let (_dir, _clock, mut store) = store();
    for _ in 0..2 {
        let code = store.issue(Scope::View).unwrap();
        store.redeem(&code, "phone").unwrap();
    }
    assert!(store.revoke("phone").is_err());
    assert_eq!(store.list().count(), 2);
    let id = store.list().next().unwrap().id.clone();
    assert!(store.revoke(&id).unwrap());
    assert!(store.revoke("phone").unwrap());
}

#[test]
fn failed_write_leaves_store_and_pairing_available_for_retry() {
    let (dir, _clock, mut store) = store();
    let path = dir.path().join("devices.toml");
    let code = store.issue(Scope::Full).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(store.redeem(&code, "desk").is_err());
    assert_eq!(store.list().count(), 0);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    fs::remove_dir(&path).unwrap();
    let token = store.redeem(&code, "desk").unwrap();
    let saved = fs::read_to_string(&path).unwrap();
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    assert!(store.verify(&token).is_none());
    assert!(store.revoke("desk").is_err());
    assert_eq!(store.list().next().unwrap().last_used, None);
    fs::remove_dir(&path).unwrap();
    fs::write(&path, saved).unwrap();
    assert!(store.verify(&token).is_some());
}

#[test]
fn origin_matches_only_allowed_origins() {
    let own = ["https://perch.test".into(), "http://127.0.0.1:7878".into()];
    let tauri = ["tauri://localhost".into(), "http://tauri.localhost".into()];
    for origin in [
        "https://perch.test",
        "HTTPS://PERCH.TEST:443",
        "http://127.0.0.1:7878",
        "tauri://localhost",
        "http://tauri.localhost:80",
    ] {
        assert_eq!(check_origin(Some(origin), &own, &tauri), Ok(()), "{origin}");
    }
    for origin in [
        None,
        Some("https://evil.test"),
        Some("https://perch.test.evil.test"),
        Some("http://perch.test"),
        Some("https://perch.test:80"),
        Some("https://perch.test/"),
        Some("https://perch.test#fragment"),
        Some("https://evil.test@perch.test"),
        Some("https://perch.test?x=1"),
        Some("https://perch.test https://evil.test"),
        Some("https://perch.test,https://evil.test"),
        Some("https://tauri.localhost"),
        Some("tauri://evil.test"),
        Some("null"),
        Some(""),
    ] {
        assert_eq!(
            check_origin(origin, &own, &tauri),
            Err(Reject::BadOrigin),
            "{origin:?}"
        );
    }
    assert_eq!(
        check_origin(Some("https://perch.test"), &[], &[]),
        Err(Reject::BadOrigin)
    );
}

#[test]
fn absent_origin_requires_a_valid_hello_token_and_bad_origin_is_always_rejected() {
    let (_dir, _clock, mut store) = store();
    let code = store.issue(Scope::Full).unwrap();
    let token = store.redeem(&code, "native").unwrap();
    let device = store.verify(&token);
    assert_eq!(check_hello_origin(None, &[], &[], device.as_ref()), Ok(()));
    assert_eq!(
        check_hello_origin(None, &[], &[], None),
        Err(Reject::MissingOrInvalidToken)
    );
    assert_eq!(
        check_hello_origin(None, &[], &[], store.verify("invalid").as_ref()),
        Err(Reject::MissingOrInvalidToken)
    );
    assert_eq!(
        check_hello_origin(Some("https://evil.test"), &[], &[], device.as_ref()),
        Err(Reject::BadOrigin)
    );
}

#[test]
fn host_matches_only_allowed_authorities() {
    let allowlist = [
        "perch.test".into(),
        "localhost:7878".into(),
        "[::1]:443".into(),
    ];
    for host in [
        "perch.test",
        "PERCH.TEST:443",
        "perch.test:80",
        "LOCALHOST:7878",
        "[0:0:0:0:0:0:0:1]",
    ] {
        assert_eq!(check_host(Some(host), &allowlist), Ok(()), "{host}");
    }
    for host in [
        None,
        Some("evil.test"),
        Some("perch.test.evil.test"),
        Some("perch.test:7878"),
        Some("localhost"),
        Some("localhost:443"),
        Some("[::1]:80"),
        Some("[::1]:+443"),
        Some("::1"),
        Some("https://perch.test"),
        Some("evil.test@perch.test"),
        Some("perch.test:"),
        Some("perch.test:65536"),
        Some("perch.test/"),
        Some("perch.test,evil.test"),
        Some("perch.test "),
    ] {
        assert_eq!(
            check_host(host, &allowlist),
            Err(Reject::BadHost),
            "{host:?}"
        );
    }
    assert_eq!(
        check_host(Some("perch.test"), &["*".into()]),
        Err(Reject::BadHost)
    );
    assert_eq!(check_host(Some("perch.test"), &[]), Err(Reject::BadHost));
}

#[test]
fn view_scope_allows_read_and_rejects_input_and_commands() {
    for access in [Access::Read, Access::Input, Access::Command] {
        assert_eq!(Scope::Full.check(access), Ok(()));
    }
    assert_eq!(Scope::View.check(Access::Read), Ok(()));
    assert_eq!(
        Scope::View.check(Access::Input),
        Err(Reject::InsufficientScope)
    );
    assert_eq!(
        Scope::View.check(Access::Command),
        Err(Reject::InsufficientScope)
    );
}

#[test]
fn rejections_map_to_http_statuses() {
    assert_eq!(Reject::MissingOrInvalidToken.status(), 401);
    for rejection in [
        Reject::BadOrigin,
        Reject::BadHost,
        Reject::InsufficientScope,
    ] {
        assert_eq!(rejection.status(), 403);
    }
}

#[test]
fn transport_reads_bearer_or_cookie_credentials() {
    let token = URL_SAFE_NO_PAD.encode([1; 32]);
    let auth = format!("bEaReR  {token}");
    let cookie = format!("theme=dark; device={token}");
    assert_eq!(bearer_token(&auth), Some(token.as_str()));
    assert_eq!(cookie_token(&cookie, "device"), Some(token.as_str()));
    assert_eq!(
        request_token(Some(&auth), None, "device"),
        Some(token.as_str())
    );
    assert_eq!(
        request_token(None, Some(&cookie), "device"),
        Some(token.as_str())
    );
    let other = URL_SAFE_NO_PAD.encode([2; 32]);
    let other_cookie = format!("device={other}");
    assert_eq!(
        request_token(Some(&auth), Some(&other_cookie), "device"),
        Some(token.as_str())
    );
    assert_eq!(
        request_token(Some("Basic invalid"), Some(&cookie), "device"),
        None
    );
    assert_eq!(
        cookie_token(&format!("device=bad; {cookie}"), "device"),
        None
    );
    assert_eq!(
        cookie_token(&format!("device={token}; {cookie}"), "device"),
        None
    );
    assert_eq!(cookie_token(&cookie, "other"), None);
    assert_eq!(bearer_token(&format!("Bearer {token}=")), None);
    assert_eq!(bearer_token(&format!("Bearer {token}, {other}")), None);
}

#[test]
fn query_token_is_ignored() {
    let token = URL_SAFE_NO_PAD.encode([1; 32]);
    let request = Request::builder()
        .uri(format!("/ws?token={token}"))
        .body(())
        .unwrap();
    let headers = request.headers();
    let authorization = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok());
    let cookie = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok());
    assert_eq!(request_token(authorization, cookie, "device"), None);
}
