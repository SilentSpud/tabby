//! Credit-based backpressure (CONTRACTS 2.1), ported from the `PTYDataQueue` in
//! `app/lib/pty.ts`.
//!
//! Every byte a producer pushes counts as unacknowledged until the frontend calls
//! `stream_ack(id, bytes)` after consuming it. Once more than [`FlowConfig::max_unacked`] bytes
//! are outstanding the stream is *paused*: producers block in [`FlowControl::wait_blocking`] /
//! [`FlowControl::wait`] (which for a PTY means the reader thread stops reading, so the kernel
//! buffer fills and the child blocks, exactly like `pty.pause()` in node-pty). It resumes once the
//! outstanding amount drops to [`FlowConfig::low_water`] or below.

use parking_lot::{Condvar, Mutex};
use tokio::sync::Notify;

/// Default pause threshold: 4 MiB unacknowledged.
pub const MAX_UNACKED: usize = 4 * 1024 * 1024;
/// Default resume threshold: 1 MiB unacknowledged.
pub const LOW_WATER: usize = 1024 * 1024;

/// Thresholds for one stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlowConfig {
    /// Disable to never pause (for consumers that don't ack).
    pub enabled: bool,
    pub max_unacked: usize,
    pub low_water: usize,
}

impl Default for FlowConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            max_unacked: MAX_UNACKED,
            low_water: LOW_WATER,
        }
    }
}

#[derive(Debug, Default)]
struct State {
    unacked: usize,
    paused: bool,
    closed: bool,
}

/// Shared credit counter between the producer and `stream_ack`.
#[derive(Debug)]
pub struct FlowControl {
    config: FlowConfig,
    state: Mutex<State>,
    cond: Condvar,
    notify: Notify,
}

impl FlowControl {
    /// Starts unpaused with nothing outstanding.
    pub fn new(config: FlowConfig) -> Self {
        Self {
            config,
            state: Mutex::new(State::default()),
            cond: Condvar::new(),
            notify: Notify::new(),
        }
    }

    /// The thresholds this stream was opened with.
    pub fn config(&self) -> FlowConfig {
        self.config
    }

    /// Record `len` more bytes as sent (unacknowledged).
    pub fn add(&self, len: usize) {
        let mut s = self.state.lock();
        s.unacked = s.unacked.saturating_add(len);
        if self.config.enabled && s.unacked > self.config.max_unacked {
            s.paused = true;
        }
    }

    /// The frontend consumed `len` bytes.
    pub fn ack(&self, len: usize) {
        let mut s = self.state.lock();
        s.unacked = s.unacked.saturating_sub(len);
        if s.paused && s.unacked <= self.config.low_water {
            s.paused = false;
            drop(s);
            self.wake();
        }
    }

    /// Forget all outstanding credit (used when a new consumer attaches).
    pub fn reset(&self) {
        let mut s = self.state.lock();
        s.unacked = 0;
        s.paused = false;
        drop(s);
        self.wake();
    }

    /// Wake every waiting producer; they return `false` from the wait functions from now on.
    pub fn close(&self) {
        self.state.lock().closed = true;
        self.wake();
    }

    /// Whether producers are currently being held back.
    pub fn is_paused(&self) -> bool {
        self.state.lock().paused
    }

    /// Whether [`FlowControl::close`] was called.
    pub fn is_closed(&self) -> bool {
        self.state.lock().closed
    }

    /// Bytes sent and not yet acknowledged.
    pub fn unacked(&self) -> usize {
        self.state.lock().unacked
    }

    fn wake(&self) {
        self.cond.notify_all();
        self.notify.notify_waiters();
    }

    /// Block the current thread while paused. Returns `false` if the stream was closed.
    pub fn wait_blocking(&self) -> bool {
        let mut s = self.state.lock();
        while s.paused && !s.closed {
            self.cond.wait(&mut s);
        }
        !s.closed
    }

    /// Wait asynchronously while paused. Returns `false` if the stream was closed.
    pub async fn wait(&self) -> bool {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            // Register before checking the state so a wake-up between the check and the await
            // isn't lost.
            notified.as_mut().enable();
            {
                let s = self.state.lock();
                if s.closed {
                    return false;
                }
                if !s.paused {
                    return true;
                }
            }
            notified.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::time::Duration;

    fn small() -> FlowConfig {
        FlowConfig {
            enabled: true,
            max_unacked: 100,
            low_water: 25,
        }
    }

    #[test]
    fn pauses_above_max_and_resumes_at_low_water() {
        let f = FlowControl::new(small());
        f.add(100);
        assert!(!f.is_paused());
        f.add(1);
        assert!(f.is_paused());
        f.ack(50);
        assert!(f.is_paused(), "51 outstanding is above the low-water mark");
        f.ack(26);
        assert!(!f.is_paused());
    }

    #[test]
    fn disabled_never_pauses() {
        let f = FlowControl::new(FlowConfig {
            enabled: false,
            ..small()
        });
        f.add(10_000);
        assert!(!f.is_paused());
        assert!(f.wait_blocking());
    }

    #[test]
    fn blocking_wait_released_by_ack() {
        let f = Arc::new(FlowControl::new(small()));
        f.add(200);
        let f2 = f.clone();
        let t = std::thread::spawn(move || f2.wait_blocking());
        std::thread::sleep(Duration::from_millis(50));
        assert!(!t.is_finished());
        f.ack(200);
        assert!(t.join().unwrap());
    }

    #[test]
    fn blocking_wait_released_by_close() {
        let f = Arc::new(FlowControl::new(small()));
        f.add(200);
        let f2 = f.clone();
        let t = std::thread::spawn(move || f2.wait_blocking());
        std::thread::sleep(Duration::from_millis(20));
        f.close();
        assert!(!t.join().unwrap());
    }

    #[tokio::test]
    async fn async_wait_released_by_ack() {
        let f = Arc::new(FlowControl::new(small()));
        f.add(200);
        let f2 = f.clone();
        let t = tokio::spawn(async move { f2.wait().await });
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!t.is_finished());
        f.ack(190);
        assert!(t.await.unwrap());
    }

    #[test]
    fn reset_clears_credit() {
        let f = FlowControl::new(small());
        f.add(500);
        f.reset();
        assert_eq!(f.unacked(), 0);
        assert!(!f.is_paused());
    }
}
