//! Bounds on work that runs off the daemon's loop: a counted slot, and a
//! deadline for the reply.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::Duration;

/// One of at most `max` places counted in `running`, given back on drop.
pub(super) struct Slot(&'static AtomicUsize);

impl Slot {
    pub(super) fn take(running: &'static AtomicUsize, max: usize) -> Option<Self> {
        running
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| {
                (n < max).then_some(n + 1)
            })
            .ok()
            .map(|_| Self(running))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Run `work` on its own thread, keeping the slot until it exits even when
/// the client has already got its timeout.
pub(super) fn with_deadline<T: Send + 'static>(
    slot: impl Send + 'static,
    timeout: Duration,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, mpsc::RecvTimeoutError> {
    let (tx, rx) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let result = work();
        drop(slot);
        let _ = tx.send(result);
    });
    rx.recv_timeout(timeout)
}
