//! The producer side of a stream: [`StreamOutput`] and the per-stream pump task that coalesces
//! output into messages of at most [`StreamOptions::max_chunk`] bytes / [`FLUSH_INTERVAL`] and
//! sends them to the stream's [`StreamSink`].

use crate::flow::{FlowConfig, FlowControl};
use crate::sink::{StreamEvent, StreamSink};
use crate::utf8::Utf8Splitter;
use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

/// Largest data message sent to the frontend.
pub const MAX_CHUNK: usize = 64 * 1024;
/// Largest data message of a terminal stream. Each message of 1 KiB or more costs the webview an
/// eval and a fetch, so bulk output (`cat` of a big file) goes in fewer, larger messages.
pub const TERMINAL_MAX_CHUNK: usize = 512 * 1024;
/// How long output is collected before it's sent.
pub const FLUSH_INTERVAL: Duration = Duration::from_millis(16);
/// How long an incomplete trailing UTF-8 sequence is held back before it's sent anyway
/// (`debounceTime(500)` in `app/lib/pty.ts`).
pub const UTF8_FLUSH_DELAY: Duration = Duration::from_millis(500);
/// Coalesced output past this is likely to fill a message, which gets its room at once.
const BULK: usize = 64 * 1024;
/// Most output a held stream keeps; streams without credit (SSH) could otherwise grow it unbounded.
pub const HOLD_LIMIT: usize = 16 * 1024 * 1024;

/// Per-stream options.
#[derive(Debug, Clone, Copy)]
pub struct StreamOptions {
    pub flow: FlowConfig,
    /// Never end a message in the middle of a UTF-8 sequence (terminal streams).
    pub utf8_split: bool,
    pub max_chunk: usize,
    pub flush_interval: Duration,
}

impl Default for StreamOptions {
    fn default() -> Self {
        Self {
            flow: FlowConfig::default(),
            utf8_split: false,
            max_chunk: MAX_CHUNK,
            flush_interval: FLUSH_INTERVAL,
        }
    }
}

impl StreamOptions {
    /// Defaults for terminal output: UTF-8 aware splitting on, larger messages.
    pub fn terminal() -> Self {
        Self {
            utf8_split: true,
            max_chunk: TERMINAL_MAX_CHUNK,
            ..Self::default()
        }
    }
}

pub(crate) enum Msg {
    Data(Vec<u8>),
    Event(StreamEvent),
    /// Flush everything, send the optional final event and `closed`, then stop.
    Finish(Option<StreamEvent>),
}

type OnFinished = Box<dyn FnOnce(u32) + Send>;

enum HeldItem {
    Data(Vec<u8>),
    Event(StreamEvent),
}

#[derive(Default)]
struct HoldBuffer {
    items: VecDeque<HeldItem>,
    bytes: usize,
    dropped: bool,
}

/// Where the pump sends: the consumer's sink, or a hold buffer while the stream changes hands.
/// One lock covers sending and counting, so a hold or attach never splits a chunk from its count.
pub(crate) struct Target {
    pub(crate) sink: Arc<dyn StreamSink>,
    /// Bytes sent to `sink`: the `position` of the next event.
    position: u64,
    held: Option<HoldBuffer>,
    /// The pump ended while held: the registry entry stays until the next attach replays the end.
    ended_while_held: bool,
}

impl Target {
    fn send_data(&mut self, id: u32, data: Vec<u8>) {
        if let Some(held) = &mut self.held {
            held.bytes += data.len();
            held.items.push_back(HeldItem::Data(data));
            while held.bytes > HOLD_LIMIT {
                match held.items.iter().position(|i| matches!(i, HeldItem::Data(_))) {
                    Some(i) => {
                        if let Some(HeldItem::Data(d)) = held.items.remove(i) {
                            held.bytes -= d.len();
                        }
                        held.dropped = true;
                    }
                    None => break,
                }
            }
            return;
        }
        self.position += data.len() as u64;
        if let Err(e) = self.sink.send_data(data) {
            log::debug!("stream {id}: dropping output: {e}");
        }
    }

    fn send_event(&mut self, id: u32, mut event: StreamEvent) {
        if let Some(held) = &mut self.held {
            held.items.push_back(HeldItem::Event(event));
            return;
        }
        event.position = self.position;
        if let Err(e) = self.sink.send_event(&event) {
            log::debug!("stream {id}: dropping event: {e}");
        }
    }
}

pub(crate) struct Shared {
    pub(crate) id: u32,
    pub(crate) flow: FlowControl,
    pub(crate) target: Mutex<Target>,
    pub(crate) tx: mpsc::UnboundedSender<Msg>,
    pub(crate) finished: AtomicBool,
    /// [`StreamOptions::max_chunk`], until [`StreamOutput::set_max_chunk`] changes it.
    max_chunk: AtomicUsize,
    pub(crate) on_finished: Mutex<Option<OnFinished>>,
}

/// Handle a backend uses to emit output and events. Cheap to clone; all clones feed the same
/// stream in order.
#[derive(Clone)]
pub struct StreamOutput {
    pub(crate) shared: Arc<Shared>,
}

impl StreamOutput {
    /// Create an output and spawn its pump on the Tauri async runtime. Most code should use
    /// [`crate::StreamRegistry::open`] instead, which also assigns an id and registers the
    /// backend.
    pub fn new(id: u32, sink: Arc<dyn StreamSink>, options: StreamOptions) -> Self {
        let (tx, rx) = mpsc::unbounded_channel();
        let shared = Arc::new(Shared {
            id,
            flow: FlowControl::new(options.flow),
            target: Mutex::new(Target {
                sink,
                position: 0,
                held: None,
                ended_while_held: false,
            }),
            tx,
            finished: AtomicBool::new(false),
            max_chunk: AtomicUsize::new(options.max_chunk),
            on_finished: Mutex::new(None),
        });
        tauri::async_runtime::spawn(pump(shared.clone(), rx, options));
        Self { shared }
    }

    /// The stream id the frontend addresses.
    pub fn id(&self) -> u32 {
        self.shared.id
    }

    /// The credit counter `stream_ack` feeds.
    pub fn flow(&self) -> &FlowControl {
        &self.shared.flow
    }

    /// Largest data message from now on: a channel that turns out to be a terminal (an SSH PTY)
    /// takes [`TERMINAL_MAX_CHUNK`].
    pub fn set_max_chunk(&self, max_chunk: usize) {
        self.shared.max_chunk.store(max_chunk.max(1), Ordering::Relaxed);
    }

    /// Current cap on one data message, in bytes.
    pub fn max_chunk(&self) -> usize {
        self.shared.max_chunk.load(Ordering::Relaxed)
    }

    /// True once [`finish`](Self::finish) was called or the stream was closed.
    pub fn is_finished(&self) -> bool {
        self.shared.finished.load(Ordering::SeqCst)
    }

    /// Queue output without waiting for credit. Use from producers that can't block; prefer
    /// [`push_blocking`](Self::push_blocking) / [`push`](Self::push) so backpressure works.
    /// Returns `false` if the stream is finished.
    pub fn try_push(&self, data: Vec<u8>) -> bool {
        if data.is_empty() {
            return !self.is_finished();
        }
        if self.is_finished() {
            return false;
        }
        self.shared.flow.add(data.len());
        self.shared.tx.send(Msg::Data(data)).is_ok()
    }

    /// Block the calling thread until the consumer has acked enough output, then queue `data`.
    /// For producers running on their own thread (e.g. a PTY reader). Returns `false` once
    /// the stream is finished, which is the producer's cue to stop.
    pub fn push_blocking(&self, data: Vec<u8>) -> bool {
        if !self.shared.flow.wait_blocking() {
            return false;
        }
        self.try_push(data)
    }

    /// Async version of [`push_blocking`](Self::push_blocking).
    pub async fn push(&self, data: Vec<u8>) -> bool {
        if !self.shared.flow.wait().await {
            return false;
        }
        self.try_push(data)
    }

    /// Wait (blocking) until the stream isn't paused. `false` if finished.
    pub fn wait_writable_blocking(&self) -> bool {
        self.shared.flow.wait_blocking()
    }

    /// Wait (async) until the stream isn't paused. `false` if finished.
    pub async fn wait_writable(&self) -> bool {
        self.shared.flow.wait().await
    }

    /// Send a kind-specific event, ordered after all output pushed so far.
    pub fn event(&self, event: StreamEvent) -> bool {
        if self.is_finished() {
            return false;
        }
        self.shared.tx.send(Msg::Event(event)).is_ok()
    }

    /// End the stream: flush pending output, send `final_event` (e.g. `exit` or `error`) if
    /// any, then `closed`, and remove the stream from its registry. Idempotent: only the first
    /// call has an effect.
    pub fn finish(&self, final_event: Option<StreamEvent>) {
        if self.shared.finished.swap(true, Ordering::SeqCst) {
            return;
        }
        let _ = self.shared.tx.send(Msg::Finish(final_event));
        // Release producers blocked on credit.
        self.shared.flow.close();
    }

    /// Point the stream at a new consumer (e.g. after a window reload) and forget outstanding
    /// credit. A held stream first replays what it held into `sink`, which then owes credit for it.
    pub fn attach(&self, sink: Arc<dyn StreamSink>) {
        let id = self.shared.id;
        let mut target = self.shared.target.lock();
        target.sink = sink;
        target.position = 0;
        let held = target.held.take();
        let replayed = held.as_ref().map_or(0, |h| h.bytes);
        let ended = std::mem::take(&mut target.ended_while_held);
        if ended {
            // Gone from the registry before the replayed `closed` reaches the new consumer
            if let Some(cb) = self.shared.on_finished.lock().take() {
                cb(id);
            }
        }
        if let Some(held) = held {
            if held.dropped {
                log::warn!("stream {id}: output beyond {HOLD_LIMIT} bytes was dropped while held");
            }
            for item in held.items {
                match item {
                    HeldItem::Data(d) => target.send_data(id, d),
                    HeldItem::Event(e) => target.send_event(id, e),
                }
            }
        }
        drop(target);
        self.shared.flow.reset();
        if replayed > 0 && !ended {
            self.shared.flow.add(replayed);
        }
    }

    /// Hold output and events until the next [`attach`](Self::attach), which replays them: the
    /// stream is changing hands (a tab moving to another window). Returns the bytes sent to the
    /// current consumer, which has everything from before the hold once it received that many.
    pub fn hold(&self) -> u64 {
        let mut target = self.shared.target.lock();
        if target.held.is_none() {
            target.held = Some(HoldBuffer::default());
        }
        target.position
    }

    /// Whether the hold buffer's latest output ends with `tail` (tests: the pump caught up).
    #[cfg(test)]
    pub(crate) fn held_ends_with(&self, tail: &[u8]) -> bool {
        let target = self.shared.target.lock();
        let last = target.held.as_ref().and_then(|h| h.items.back());
        matches!(last, Some(HeldItem::Data(d)) if d.ends_with(tail))
    }

    /// `(len, capacity)` of each output the hold buffer keeps.
    #[cfg(test)]
    pub(crate) fn held_sizes(&self) -> Vec<(usize, usize)> {
        let target = self.shared.target.lock();
        let items = target.held.as_ref().map(|h| h.items.iter());
        items
            .into_iter()
            .flatten()
            .filter_map(|i| match i {
                HeldItem::Data(d) => Some((d.len(), d.capacity())),
                HeldItem::Event(_) => None,
            })
            .collect()
    }

    /// Discard the current consumer without holding (a stream that failed to open).
    pub(crate) fn detach_silently(&self) {
        self.shared.target.lock().sink = Arc::new(crate::sink::NullSink);
    }

    pub(crate) fn set_on_finished(&self, f: OnFinished) {
        *self.shared.on_finished.lock() = Some(f);
    }
}

struct Pump {
    shared: Arc<Shared>,
    buf: Vec<u8>,
    splitter: Option<Utf8Splitter>,
}

impl Pump {
    fn max_chunk(&self) -> usize {
        self.shared.max_chunk.load(Ordering::Relaxed)
    }

    fn send_chunks(&mut self, mut data: Vec<u8>) {
        if data.is_empty() {
            return;
        }
        let id = self.shared.id;
        let max = self.max_chunk();
        if data.len() <= max {
            // A batch grown for a full message but sent short would keep that room in flight,
            // and a hold counts only its length
            if data.len() < data.capacity() / 2 {
                data.shrink_to_fit();
            }
            self.shared.target.lock().send_data(id, data);
            return;
        }
        let mut target = self.shared.target.lock();
        // Only a single push larger than a message gets here: copy each byte once
        for chunk in data.chunks(max) {
            target.send_data(id, chunk.to_vec());
        }
    }

    /// Send buffered output; with UTF-8 splitting, hold back an incomplete trailing sequence.
    fn flush(&mut self) {
        let data = std::mem::take(&mut self.buf);
        let data = match &mut self.splitter {
            Some(s) => s.write_owned(data),
            None => data,
        };
        self.send_chunks(data);
    }

    fn flush_all(&mut self) {
        self.flush();
        if let Some(s) = &mut self.splitter {
            let rest = s.flush();
            self.send_chunks(rest);
        }
    }

    fn has_held_back(&self) -> bool {
        self.splitter
            .as_ref()
            .is_some_and(|s| !s.pending().is_empty())
    }

    fn send_event(&mut self, event: &StreamEvent) {
        self.shared.target.lock().send_event(self.shared.id, event.clone());
    }

    /// Returns `false` when the stream ended.
    fn handle(&mut self, msg: Msg) -> bool {
        match msg {
            Msg::Data(d) => {
                let max = self.max_chunk();
                // Send what fits rather than splitting a full buffer afterwards, which copies
                if !self.buf.is_empty() && self.buf.len() + d.len() > max {
                    self.flush();
                }
                if self.buf.is_empty() {
                    // A UTF-8 tail held back from the last message leads this one: flushing
                    // the batch then hands it on whole instead of copying it behind the tail
                    self.buf = match &mut self.splitter {
                        Some(s) => s.prepend_pending(d),
                        None => d,
                    };
                } else {
                    let len = self.buf.len() + d.len();
                    if len > self.buf.capacity() && len >= BULK {
                        // Grow once to a full message instead of doubling, each step a copy
                        self.buf.reserve_exact(max - self.buf.len());
                    }
                    self.buf.extend_from_slice(&d);
                }
                true
            }
            Msg::Event(e) => {
                self.flush_all();
                self.send_event(&e);
                true
            }
            Msg::Finish(e) => {
                self.flush_all();
                if let Some(e) = e {
                    if !e.is_closed() {
                        self.send_event(&e);
                    }
                }
                end(&self.shared);
                self.send_event(&StreamEvent::closed());
                false
            }
        }
    }
}

async fn pump(shared: Arc<Shared>, mut rx: mpsc::UnboundedReceiver<Msg>, options: StreamOptions) {
    let mut p = Pump {
        shared: shared.clone(),
        buf: Vec::new(),
        splitter: options.utf8_split.then(Utf8Splitter::new),
    };
    // When the last batch went out; `None` before the first one.
    let mut last_flush: Option<tokio::time::Instant> = None;

    'outer: loop {
        // Wait for the first message of a batch. If an incomplete UTF-8 sequence is held back,
        // send it anyway after a quiet period.
        let first = if p.has_held_back() {
            match tokio::time::timeout(UTF8_FLUSH_DELAY, rx.recv()).await {
                Ok(m) => m,
                Err(_) => {
                    p.flush_all();
                    continue;
                }
            }
        } else {
            rx.recv().await
        };
        let Some(first) = first else { break };
        if !p.handle(first) {
            break;
        }

        // Coalesce until the chunk is full or the flush interval passed since the previous
        // batch. After a quiet period (typing, prompts) that deadline is already over: send
        // what is queued right away instead of adding up to a flush interval of latency to
        // every echoed key. Sustained output is still batched to one message per interval.
        let now = tokio::time::Instant::now();
        let deadline = match last_flush {
            Some(t) if now < t + options.flush_interval => t + options.flush_interval,
            _ => now,
        };
        while p.buf.len() < p.max_chunk() {
            // Take whatever is already queued without waiting.
            match rx.try_recv() {
                Ok(m) => {
                    if !p.handle(m) {
                        break 'outer;
                    }
                    continue;
                }
                Err(mpsc::error::TryRecvError::Disconnected) => break 'outer,
                Err(mpsc::error::TryRecvError::Empty) => {}
            }
            if p.buf.is_empty() {
                // Only events so far; nothing to coalesce.
                break;
            }
            match tokio::time::timeout_at(deadline, rx.recv()).await {
                Ok(Some(m)) => {
                    if !p.handle(m) {
                        break 'outer;
                    }
                }
                Ok(None) => break 'outer,
                Err(_) => break,
            }
        }
        if !p.buf.is_empty() {
            last_flush = Some(tokio::time::Instant::now());
        }
        p.flush();
    }

    // Sender gone without `finish` can't happen while `shared` holds a sender, but flush anyway.
    p.flush_all();
    end(&shared);
}

/// Marks the stream finished and takes it out of its registry. Runs before `closed` is sent, so
/// a consumer acting on `closed` already finds the stream gone.
fn end(shared: &Shared) {
    shared.finished.store(true, Ordering::SeqCst);
    shared.flow.close();
    {
        let mut target = shared.target.lock();
        if target.held.is_some() {
            // Whoever takes the stream over still has to see how it ended.
            target.ended_while_held = true;
            return;
        }
    }
    if let Some(cb) = shared.on_finished.lock().take() {
        cb(shared.id);
    }
}
