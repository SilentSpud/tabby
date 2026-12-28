//! Subresource-integrity checks for registry tarballs (`dist.integrity`, `dist.shasum`).

use base64::Engine;
use sha1::Sha1;
use sha2::{Digest, Sha256, Sha384, Sha512};

use crate::PluginError;

/// SRI hash algorithms, ordered weakest first: the derived `Ord` picks the one to check.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Algorithm {
    Sha1,
    Sha256,
    Sha384,
    Sha512,
}

impl Algorithm {
    fn parse(name: &str) -> Option<Self> {
        match name {
            "sha1" => Some(Self::Sha1),
            "sha256" => Some(Self::Sha256),
            "sha384" => Some(Self::Sha384),
            "sha512" => Some(Self::Sha512),
            _ => None,
        }
    }

    fn digest(self, data: &[u8]) -> Vec<u8> {
        match self {
            Self::Sha1 => Sha1::digest(data).to_vec(),
            Self::Sha256 => Sha256::digest(data).to_vec(),
            Self::Sha384 => Sha384::digest(data).to_vec(),
            Self::Sha512 => Sha512::digest(data).to_vec(),
        }
    }
}

/// The hashes a tarball must match. Only the strongest algorithm present is checked, as SRI
/// specifies; a match against any hash of that algorithm passes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Expected {
    algorithm: Algorithm,
    digests: Vec<Vec<u8>>,
}

impl Expected {
    /// Parses an SRI string such as `sha512-<base64> sha1-<base64>`.
    pub fn from_sri(sri: &str) -> Result<Self, PluginError> {
        let mut entries: Vec<(Algorithm, Vec<u8>)> = Vec::new();
        for token in sri.split_whitespace() {
            let Some((algo, rest)) = token.split_once('-') else { continue };
            let Some(algo) = Algorithm::parse(algo) else { continue };
            let b64 = rest.split('?').next().unwrap_or_default();
            let Ok(digest) = base64::engine::general_purpose::STANDARD.decode(b64) else { continue };
            entries.push((algo, digest));
        }
        let Some(strongest) = entries.iter().map(|(a, _)| *a).max() else {
            return Err(PluginError::Integrity(format!("no supported hash in {sri:?}")));
        };
        Ok(Self {
            algorithm: strongest,
            digests: entries.into_iter().filter(|(a, _)| *a == strongest).map(|(_, d)| d).collect(),
        })
    }

    /// A hex SHA-1, as in the legacy `dist.shasum`.
    pub fn from_shasum(hex: &str) -> Result<Self, PluginError> {
        let hex = hex.trim();
        if hex.len() != 40 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(PluginError::Integrity(format!("invalid shasum {hex:?}")));
        }
        let digest = (0..20).map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap()).collect();
        Ok(Self { algorithm: Algorithm::Sha1, digests: vec![digest] })
    }

    /// Prefers `integrity`; falls back to `shasum`; refuses tarballs with neither.
    pub fn from_dist(integrity: Option<&str>, shasum: Option<&str>) -> Result<Self, PluginError> {
        match (integrity, shasum) {
            (Some(sri), _) => Self::from_sri(sri),
            (None, Some(hex)) => Self::from_shasum(hex),
            (None, None) => Err(PluginError::Integrity("the registry gave no integrity information".into())),
        }
    }

    /// The SRI form (`sha512-...`) of `data`'s SHA-512, for fixtures and diagnostics.
    pub fn sri_of(data: &[u8]) -> String {
        format!("sha512-{}", base64::engine::general_purpose::STANDARD.encode(Sha512::digest(data)))
    }

    /// Fails with `Integrity` unless `data` hashes to one of the expected digests.
    pub fn verify(&self, data: &[u8]) -> Result<(), PluginError> {
        let actual = self.algorithm.digest(data);
        if self.digests.contains(&actual) {
            Ok(())
        } else {
            Err(PluginError::Integrity(format!("{:?} digest of the tarball does not match", self.algorithm)))
        }
    }
}
