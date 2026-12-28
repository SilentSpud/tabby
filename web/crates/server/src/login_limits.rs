//! Failed local logins per account and per client address, in this process (plan §3.4a). A few free failures,
//! then each further one locks the key for twice as long as the last, up to [`MAX_LOCK`]. A locked attempt is
//! refused before any hashing, so a locked-out guesser learns nothing and costs nothing.
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Failures an account gets before it is locked for a while.
pub const ACCOUNT_FREE: u32 = 5;
/// Higher: one address may be a whole office behind NAT.
pub const IP_FREE: u32 = 20;
const FIRST_LOCK: Duration = Duration::from_secs(30);
/// Longest lockout.
pub const MAX_LOCK: Duration = Duration::from_secs(3600);
/// A key with no failure for this long, and no lock, starts over.
const FORGET: Duration = Duration::from_secs(3600);
/// Keys kept before stale ones are dropped; bounds what a username-spraying client can make us hold.
const MAX_KEYS: usize = 100_000;

#[derive(Clone, Copy, Debug)]
struct Entry {
    failures: u32,
    last: Instant,
    locked_until: Option<Instant>,
}

#[derive(Default)]
struct Inner {
    accounts: HashMap<String, Entry>,
    ips: HashMap<IpAddr, Entry>,
}

/// Failed-login counts per account and address, in memory.
#[derive(Default)]
pub struct LoginLimits(Mutex<Inner>);

fn lock_for(failures: u32, free: u32) -> Option<Duration> {
    let over = failures.checked_sub(free)?;
    Some(FIRST_LOCK.saturating_mul(1u32.checked_shl(over).unwrap_or(u32::MAX)).min(MAX_LOCK))
}

fn remaining(entry: Option<&Entry>, now: Instant) -> Option<Duration> {
    entry?.locked_until.filter(|t| *t > now).map(|t| t - now)
}

fn bump(entry: &mut Entry, free: u32, now: Instant) {
    if entry.locked_until.is_none_or(|t| t <= now) && now.duration_since(entry.last) > FORGET {
        entry.failures = 0;
    }
    entry.failures += 1;
    entry.last = now;
    entry.locked_until = lock_for(entry.failures, free).map(|d| now + d);
}

fn prune<K: std::hash::Hash + Eq>(map: &mut HashMap<K, Entry>, now: Instant) {
    if map.len() < MAX_KEYS {
        return;
    }
    map.retain(|_, e| e.locked_until.is_some_and(|t| t > now) || now.duration_since(e.last) <= FORGET);
    if map.len() >= MAX_KEYS {
        map.retain(|_, e| e.locked_until.is_some_and(|t| t > now));
    }
}

/// Usernames differing only in case share a count, so case can't multiply the guesses.
pub fn account_key(username: &str) -> String {
    username.to_lowercase()
}

impl LoginLimits {
    fn inner(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// How long until this account or address may try again, if either is locked.
    pub fn locked(&self, account: &str, ip: IpAddr, now: Instant) -> Option<Duration> {
        let inner = self.inner();
        let a = remaining(inner.accounts.get(account), now);
        let i = remaining(inner.ips.get(&ip), now);
        a.max(i)
    }

    /// Counts a failure against both, locking either that is past its free tries.
    pub fn failed(&self, account: &str, ip: IpAddr, now: Instant) {
        let mut inner = self.inner();
        prune(&mut inner.accounts, now);
        prune(&mut inner.ips, now);
        let fresh = Entry { failures: 0, last: now, locked_until: None };
        bump(inner.accounts.entry(account.to_owned()).or_insert(fresh), ACCOUNT_FREE, now);
        bump(inner.ips.entry(ip).or_insert(fresh), IP_FREE, now);
    }

    /// The account's count starts over. The address's doesn't: one valid account mustn't reset a sprayer.
    pub fn succeeded(&self, account: &str) {
        self.inner().accounts.remove(account);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IP: IpAddr = IpAddr::V4(std::net::Ipv4Addr::new(192, 0, 2, 1));

    #[test]
    fn backoff_doubles_up_to_the_cap() {
        assert_eq!(lock_for(4, 5), None);
        assert_eq!(lock_for(5, 5), Some(Duration::from_secs(30)));
        assert_eq!(lock_for(6, 5), Some(Duration::from_secs(60)));
        assert_eq!(lock_for(12, 5), Some(MAX_LOCK));
        assert_eq!(lock_for(200, 5), Some(MAX_LOCK));
    }

    #[test]
    fn account_locks_after_free_failures() {
        let l = LoginLimits::default();
        let t = Instant::now();
        for _ in 0..ACCOUNT_FREE - 1 {
            l.failed("alice", IP, t);
        }
        assert_eq!(l.locked("alice", IP, t), None);
        l.failed("alice", IP, t);
        assert_eq!(l.locked("alice", IP, t), Some(Duration::from_secs(30)));
        let other: IpAddr = "198.51.100.1".parse().unwrap();
        assert!(l.locked("alice", other, t).is_some(), "the account is locked from everywhere");
        assert_eq!(l.locked("bob", IP, t), None);
        let later = t + Duration::from_secs(31);
        assert_eq!(l.locked("alice", IP, later), None);
        l.failed("alice", IP, later);
        assert_eq!(l.locked("alice", IP, later), Some(Duration::from_secs(60)));
        l.succeeded("alice");
        assert_eq!(l.locked("alice", IP, later), None);
    }

    #[test]
    fn address_locks_across_accounts() {
        let l = LoginLimits::default();
        let t = Instant::now();
        for n in 0..IP_FREE {
            l.failed(&format!("user{n}"), IP, t);
        }
        assert!(l.locked("someone-else", IP, t).is_some());
        l.succeeded("someone-else");
        assert!(l.locked("someone-else", IP, t).is_some(), "a success doesn't clear the address");
    }

    #[test]
    fn old_failures_are_forgotten() {
        let l = LoginLimits::default();
        let t = Instant::now();
        for _ in 0..ACCOUNT_FREE - 1 {
            l.failed("alice", IP, t);
        }
        let later = t + FORGET + Duration::from_secs(1);
        l.failed("alice", IP, later);
        assert_eq!(l.locked("alice", IP, later), None);
    }
}
