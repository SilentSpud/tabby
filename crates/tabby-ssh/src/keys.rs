//! Private and public key parsing (`KeyPair.parse`, `parsePublicKey`, `SshPublicKey`).

use russh::keys::{HashAlg, PrivateKey, PublicKey, PublicKeyBase64};
use serde::Serialize;

use crate::error::{Error, Result};

/// Everything `SshPublicKey` exposes synchronously in the npm API.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicKeyInfo {
    /// e.g. `ssh-ed25519`, `ecdsa-sha2-nistp256`, `ssh-rsa`
    pub algorithm: String,
    /// `SHA256:<base64, no padding>`, as printed by OpenSSH
    pub fingerprint: String,
    /// The key blob in base64 (the middle field of an OpenSSH public key line)
    pub base64: String,
    /// The key blob (SSH wire encoding)
    pub bytes: Vec<u8>,
}

impl PublicKeyInfo {
    /// Summarizes a public key for the frontend.
    pub fn new(key: &PublicKey) -> Self {
        Self {
            algorithm: key.algorithm().as_str().to_string(),
            fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
            base64: key.public_key_base64(),
            bytes: key.to_bytes().unwrap_or_default(),
        }
    }
}

/// Parse a private key (OpenSSH, PKCS#1/#8, PKCS#5-encrypted, PuTTY PPK).
pub fn parse_private_key(data: &str, passphrase: Option<&str>) -> Result<PrivateKey> {
    russh::keys::decode_secret_key(data, passphrase.filter(|p| !p.is_empty()))
        .map_err(Error::keys)
}

/// Parse an OpenSSH public key line (`ssh-ed25519 AAAA... comment`).
pub fn parse_public_key(data: &str) -> Result<PublicKey> {
    let line = data
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .ok_or_else(|| Error::new("keys", "Keys(CouldNotReadKey)"))?;
    let mut parts = line.split_whitespace();
    let algorithm = parts.next().unwrap_or_default();
    let base64 = parts
        .next()
        .ok_or_else(|| Error::new("keys", "Keys(CouldNotReadKey)"))?;
    let key = russh::keys::parse_public_key_base64(base64).map_err(Error::keys)?;
    if key.algorithm().as_str() != algorithm
        && !key.algorithm().to_certificate_type().eq(algorithm)
    {
        return Err(Error::new(
            "keys",
            format!(
                "Keys(UnsupportedKeyType {{ key_type_string: {algorithm:?} }})"
            ),
        ));
    }
    Ok(key)
}

/// The inverse of [`PublicKeyInfo::base64`].
pub fn public_key_from_base64(base64: &str) -> Result<PublicKey> {
    russh::keys::parse_public_key_base64(base64.trim()).map_err(Error::keys)
}

/// Signature hash for RSA keys. `None` (no name, or `sha1`) means the legacy SHA-1 `ssh-rsa`.
pub fn hash_alg(name: Option<&str>) -> Result<Option<HashAlg>> {
    match name {
        None | Some("sha1") => Ok(None),
        Some("sha256") => Ok(Some(HashAlg::Sha256)),
        Some("sha512") => Ok(Some(HashAlg::Sha512)),
        Some(other) => Err(Error::invalid(format!("unknown hash algorithm {other}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ED25519_PUB: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPUzjOgUBFl1F87DlXZd/eUnBUVYsoK/qgJCqrhmiErp test@host";

    #[test]
    fn public_key_line() {
        let key = parse_public_key(ED25519_PUB).unwrap();
        let info = PublicKeyInfo::new(&key);
        assert_eq!(info.algorithm, "ssh-ed25519");
        assert!(info.fingerprint.starts_with("SHA256:"));
        assert_eq!(
            info.base64,
            "AAAAC3NzaC1lZDI1NTE5AAAAIPUzjOgUBFl1F87DlXZd/eUnBUVYsoK/qgJCqrhmiErp"
        );
        assert_eq!(info.bytes.len(), 51);
        assert_eq!(public_key_from_base64(&info.base64).unwrap(), key);
    }

    /// OpenSSH 10.6's post-quantum hybrid keys (Eugeny/tabby#12000), plain and encrypted.
    #[test]
    fn mldsa_private_keys() {
        use russh::keys::ssh_key::LineEnding;
        use russh::keys::{Algorithm, PrivateKey};
        for algorithm in [Algorithm::MlDsa44Ed25519, Algorithm::MlDsa87P384] {
            let key = PrivateKey::random(&mut rand::rng(), algorithm.clone()).unwrap();
            let encrypted = key.encrypt(&mut rand::rng(), "secret").unwrap();
            for (pem, passphrase) in [(key.to_openssh(LineEnding::LF).unwrap(), None),
                (encrypted.to_openssh(LineEnding::LF).unwrap(), Some("secret"))]
            {
                let parsed = parse_private_key(&pem, passphrase).unwrap();
                assert_eq!(parsed.algorithm(), algorithm);
                let info = PublicKeyInfo::new(parsed.public_key());
                assert_eq!(info.algorithm, algorithm.as_str());
                assert_eq!(parse_public_key(&format!("{} {}", info.algorithm, info.base64)).unwrap(), *parsed.public_key());
                let sig = parsed.sign("tabby", HashAlg::Sha512, b"data").unwrap();
                parsed.public_key().verify("tabby", b"data", &sig).unwrap();
            }
        }
    }

    #[test]
    fn rejects_private_key_as_public() {
        assert!(parse_public_key("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n").is_err());
        assert!(parse_public_key("").is_err());
        assert!(parse_public_key("ssh-rsa AAAAC3NzaC1lZDI1NTE5AAAAIPUzjOgUBFl1F87DlXZd/eUnBUVYsoK/qgJCqrhmiErp").is_err());
    }
}
