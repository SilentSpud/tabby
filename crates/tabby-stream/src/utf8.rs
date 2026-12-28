//! Port of `app/lib/utfSplitter.ts`: holds back an incomplete UTF-8 sequence at the end of a
//! chunk so that every message sent to the frontend ends on a character boundary.

/// Splits a byte stream so that no chunk ends in the middle of a UTF-8 sequence.
#[derive(Debug, Default)]
pub struct Utf8Splitter {
    pending: Vec<u8>,
}

impl Utf8Splitter {
    /// A splitter holding nothing back.
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of bytes at the end of `data` that start an incomplete multi-byte sequence.
    /// Same rule as the TypeScript version: look at the last 1-3 bytes for a lead byte whose
    /// sequence would extend past the end of the buffer.
    pub fn incomplete_tail_len(data: &[u8]) -> usize {
        // (lead byte pattern, shift, sequence length)
        const LEADS: [(u8, u32, usize); 3] = [(0b110, 5, 2), (0b1110, 4, 3), (0b11110, 3, 4)];
        let mut keep = 0;
        for (pattern, shift, len) in LEADS {
            // A lead byte at offset `o` from the end (0 = last byte) is incomplete if the
            // sequence needs more than o + 1 bytes.
            for offset in 0..len - 1 {
                if offset >= data.len() {
                    break;
                }
                let byte = data[data.len() - offset - 1];
                if byte >> shift == pattern {
                    keep = keep.max(offset + 1);
                }
            }
        }
        keep
    }

    /// Feed bytes in; returns the longest prefix (including previously held bytes) that ends on
    /// a character boundary. The rest is kept for the next call.
    pub fn write(&mut self, data: &[u8]) -> Vec<u8> {
        let mut buf = std::mem::take(&mut self.pending);
        buf.extend_from_slice(data);
        let keep = Self::incomplete_tail_len(&buf);
        self.pending = buf.split_off(buf.len() - keep);
        buf
    }

    /// Like [`write`](Self::write), but takes ownership so that the common case (nothing held
    /// back from before) returns `data` itself instead of a copy. Start a buffer with
    /// [`prepend_pending`](Self::prepend_pending) to keep it that way.
    pub fn write_owned(&mut self, mut data: Vec<u8>) -> Vec<u8> {
        if !self.pending.is_empty() {
            return self.write(&data);
        }
        let keep = Self::incomplete_tail_len(&data);
        self.pending = data.split_off(data.len() - keep);
        data
    }

    /// `data` behind the held-back bytes, which it takes over: a buffer started with this and
    /// then extended goes through [`write_owned`](Self::write_owned) without a copy. Copies
    /// only `data`, and only when something is held back.
    pub fn prepend_pending(&mut self, data: Vec<u8>) -> Vec<u8> {
        if self.pending.is_empty() {
            return data;
        }
        let mut buf = std::mem::take(&mut self.pending);
        buf.extend_from_slice(&data);
        buf
    }

    /// Bytes currently held back.
    pub fn pending(&self) -> &[u8] {
        &self.pending
    }

    /// Return and clear the held-back bytes.
    pub fn flush(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.pending)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_ascii_through() {
        let mut s = Utf8Splitter::new();
        assert_eq!(s.write(b"hello"), b"hello");
        assert!(s.pending().is_empty());
    }

    #[test]
    fn holds_back_partial_sequences() {
        let text = "aé€😀".as_bytes().to_vec(); // 1 + 2 + 3 + 4 bytes
        for split in 0..=text.len() {
            let mut s = Utf8Splitter::new();
            let mut out = s.write(&text[..split]);
            assert!(std::str::from_utf8(&out).is_ok(), "first half at {split}");
            let second = s.write(&text[split..]);
            assert!(std::str::from_utf8(&second).is_ok(), "second half at {split}");
            out.extend(second);
            out.extend(s.flush());
            assert_eq!(out, text);
        }
    }

    #[test]
    fn write_owned_matches_write() {
        let text = "aé€😀 xyz ✓".as_bytes().to_vec();
        for split in 0..=text.len() {
            let mut a = Utf8Splitter::new();
            let mut b = Utf8Splitter::new();
            let mut out_a = a.write(&text[..split]);
            let mut out_b = b.write_owned(text[..split].to_vec());
            assert_eq!(out_a, out_b);
            assert_eq!(a.pending(), b.pending());
            out_a.extend(a.write(&text[split..]));
            out_b.extend(b.write_owned(text[split..].to_vec()));
            out_a.extend(a.flush());
            out_b.extend(b.flush());
            assert_eq!(out_a, text);
            assert_eq!(out_b, text);
        }
    }

    #[test]
    fn prepend_pending_hands_the_tail_over() {
        let text = "aé€😀 xyz ✓".as_bytes();
        for split in 0..=text.len() {
            let mut s = Utf8Splitter::new();
            let mut out = s.write_owned(text[..split].to_vec());
            let buf = s.prepend_pending(text[split..].to_vec());
            assert!(s.pending().is_empty());
            out.extend(s.write_owned(buf));
            out.extend(s.flush());
            assert_eq!(out, text);
        }
        let mut s = Utf8Splitter::new();
        let data = b"abc".to_vec();
        let ptr = data.as_ptr();
        let buf = s.prepend_pending(data);
        assert_eq!(buf.as_ptr(), ptr, "nothing held back: no copy");
    }

    #[test]
    fn byte_by_byte() {
        let text = "日本語 ✓ 😀 done".as_bytes();
        let mut s = Utf8Splitter::new();
        let mut out = Vec::new();
        for b in text {
            let chunk = s.write(std::slice::from_ref(b));
            assert!(std::str::from_utf8(&chunk).is_ok());
            out.extend(chunk);
        }
        assert_eq!(out, text);
    }

    #[test]
    fn flush_returns_dangling_bytes() {
        let mut s = Utf8Splitter::new();
        assert_eq!(s.write(&[b'x', 0xE2, 0x82]), b"x");
        assert_eq!(s.flush(), vec![0xE2, 0x82]);
    }
}
