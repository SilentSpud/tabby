//! Vault format 2, byte for byte the construction in `plugins/tabby-core/src/services/vault.crypto.ts`:
//! Argon2id derives a 256-bit key, AES-256-GCM encrypts `JSON.stringify(content)` with the header
//! `[version, cipher, algorithm, salt, memory, iterations, parallelism]` as additional data.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{AeadCore, Aes256Gcm, Nonce};
use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use base64::Engine;
use serde::{Deserialize, Serialize};
use tabby_stream::{Error, Result};
use zeroize::Zeroizing;

const KEY_LENGTH: usize = 32;
const NONCE_LENGTH: usize = 12;
const TAG_LENGTH: usize = 16;
const SALT_LENGTH: usize = 16;

/// `VAULT_KDF_DEFAULTS` in vault.crypto.ts
const DEFAULT_MEMORY: u32 = 19456;
const DEFAULT_ITERATIONS: u32 = 2;
const DEFAULT_PARALLELISM: u32 = 1;
/// `ARGON2_LIMITS`: the parameters come from a config file that sync may have written
const MAX_MEMORY: u32 = 1024 * 1024;
const MAX_ITERATIONS: u32 = 64;
const MAX_PARALLELISM: u32 = 16;

// The JS decoder stops at the first '=' and doesn't insist on padding.
const B64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

/// Key derivation settings stored with a vault; `memory` is in KiB, `salt` base64.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Argon2idParams {
    pub algorithm: String,
    pub salt: String,
    pub memory: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

impl Argon2idParams {
    fn is_default(&self) -> bool {
        self.algorithm == "argon2id"
            && self.memory == DEFAULT_MEMORY
            && self.iterations == DEFAULT_ITERATIONS
            && self.parallelism == DEFAULT_PARALLELISM
    }
}

/// The vault as saved in the config: AES-256-GCM ciphertext and what is needed to derive its key.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredVaultV2 {
    pub version: u32,
    pub kdf: Argon2idParams,
    pub cipher: String,
    pub nonce: String,
    pub contents: String,
}

/// The key derived last, so re-encrypting on every save doesn't run Argon2 again.
pub struct DerivedKey {
    kdf: Argon2idParams,
    key: Zeroizing<[u8; KEY_LENGTH]>,
}

type GcmNonce = Nonce<<Aes256Gcm as AeadCore>::NonceSize>;

fn gcm_nonce(bytes: &[u8]) -> Result<&GcmNonce> {
    bytes.try_into().map_err(|_| bad_decrypt())
}

/// The one error for a wrong passphrase and damaged data, so neither can be told apart.
pub fn bad_decrypt() -> Error {
    Error::new("bad_decrypt", "incorrect passphrase or corrupted vault")
}

/// Parses a stored vault; anything but a valid format 2 vault is an error.
pub fn parse(value: &serde_json::Value) -> Result<StoredVaultV2> {
    if value.get("version").and_then(|v| v.as_u64()) != Some(2) {
        return Err(Error::new("unsupported_format", "only format 2 vaults can be opened here"));
    }
    let vault: StoredVaultV2 = serde_json::from_value(value.clone()).map_err(|_| bad_decrypt())?;
    let k = &vault.kdf;
    let valid = vault.cipher == "aes-256-gcm"
        && k.algorithm == "argon2id"
        && (1..=MAX_PARALLELISM).contains(&k.parallelism)
        && (8 * k.parallelism..=MAX_MEMORY).contains(&k.memory)
        && (1..=MAX_ITERATIONS).contains(&k.iterations);
    if !valid {
        return Err(bad_decrypt());
    }
    Ok(vault)
}

fn additional_data(version: u32, cipher: &str, kdf: &Argon2idParams) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!([
        version, cipher, kdf.algorithm, kdf.salt, kdf.memory, kdf.iterations, kdf.parallelism,
    ]))
    .expect("a JSON array always serializes")
}

fn derive(passphrase: &str, kdf: &Argon2idParams, cache: &mut Option<DerivedKey>) -> Result<Zeroizing<[u8; KEY_LENGTH]>> {
    if let Some(cached) = cache.as_ref().filter(|c| c.kdf == *kdf) {
        return Ok(cached.key.clone());
    }
    let salt = B64.decode(&kdf.salt).map_err(|_| bad_decrypt())?;
    if salt.len() < 8 {
        return Err(bad_decrypt());
    }
    let params = argon2::Params::new(kdf.memory, kdf.iterations, kdf.parallelism, Some(KEY_LENGTH))
        .map_err(|_| bad_decrypt())?;
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; KEY_LENGTH]);
    argon
        .hash_password_into(passphrase.as_bytes(), &salt, key.as_mut())
        .map_err(|e| Error::other(format!("argon2: {e}")))?;
    *cache = Some(DerivedKey { kdf: kdf.clone(), key: key.clone() });
    Ok(key)
}

/// Decrypts to the vault's JSON content. `cache` is the session's last derived key.
pub fn decrypt(vault: &StoredVaultV2, passphrase: &str, cache: &mut Option<DerivedKey>) -> Result<serde_json::Value> {
    let nonce = B64.decode(&vault.nonce).map_err(|_| bad_decrypt())?;
    let encrypted = B64.decode(&vault.contents).map_err(|_| bad_decrypt())?;
    if nonce.len() != NONCE_LENGTH || encrypted.len() < TAG_LENGTH {
        return Err(bad_decrypt());
    }
    let key = derive(passphrase, &vault.kdf, cache)?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|_| bad_decrypt())?;
    let aad = additional_data(vault.version, &vault.cipher, &vault.kdf);
    let plain = Zeroizing::new(
        cipher
            .decrypt(gcm_nonce(&nonce)?, Payload { msg: &encrypted, aad: &aad })
            .map_err(|_| bad_decrypt())?,
    );
    match serde_json::from_slice::<serde_json::Value>(&plain) {
        Ok(v) if v.is_object() => Ok(v),
        _ => Err(bad_decrypt()),
    }
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).map_err(|e| Error::other(format!("no randomness: {e}")))?;
    Ok(buf)
}

/// Encrypts `content`. Like `encryptVault`, reuses `previous`'s salt (and the cached key) only when
/// it has the current KDF parameters and the cached key belongs to it; the nonce is always fresh.
pub fn encrypt(
    content: &serde_json::Value,
    passphrase: &str,
    previous: Option<&StoredVaultV2>,
    cache: &mut Option<DerivedKey>,
) -> Result<StoredVaultV2> {
    let reusable = previous
        .map(|p| &p.kdf)
        .filter(|kdf| kdf.is_default() && cache.as_ref().is_some_and(|c| c.kdf == **kdf));
    let kdf = match reusable {
        Some(kdf) => kdf.clone(),
        None => Argon2idParams {
            algorithm: "argon2id".into(),
            salt: B64.encode(random::<SALT_LENGTH>()?),
            memory: DEFAULT_MEMORY,
            iterations: DEFAULT_ITERATIONS,
            parallelism: DEFAULT_PARALLELISM,
        },
    };
    let key = derive(passphrase, &kdf, cache)?;
    let cipher = Aes256Gcm::new_from_slice(key.as_ref()).map_err(|e| Error::other(e.to_string()))?;
    let nonce = random::<NONCE_LENGTH>()?;
    let aad = additional_data(2, "aes-256-gcm", &kdf);
    let plain = Zeroizing::new(serde_json::to_vec(content).map_err(|e| Error::other(e.to_string()))?);
    let encrypted = cipher
        .encrypt(gcm_nonce(&nonce)?, Payload { msg: &plain, aad: &aad })
        .map_err(|e| Error::other(e.to_string()))?;
    Ok(StoredVaultV2 {
        version: 2,
        kdf,
        cipher: "aes-256-gcm".into(),
        nonce: B64.encode(nonce),
        contents: B64.encode(encrypted),
    })
}

/// AES-256-GCM with a random nonce: `nonce || ciphertext || tag`. Seals the passphrase under the
/// key-wrapping key on platforms where the OS releases a key rather than the data itself.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn seal(key: &[u8; KEY_LENGTH], plain: &[u8], aad: &[u8]) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| Error::other(e.to_string()))?;
    let nonce = random::<NONCE_LENGTH>()?;
    let mut out = nonce.to_vec();
    out.extend(
        cipher
            .encrypt(gcm_nonce(&nonce)?, Payload { msg: plain, aad })
            .map_err(|e| Error::other(e.to_string()))?,
    );
    Ok(out)
}

/// Opens what [`seal`] produced; `aad` must match.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn open(key: &[u8; KEY_LENGTH], sealed: &[u8], aad: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    if sealed.len() < NONCE_LENGTH + TAG_LENGTH {
        return Err(bad_decrypt());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| Error::other(e.to_string()))?;
    let (nonce, encrypted) = sealed.split_at(NONCE_LENGTH);
    cipher
        .decrypt(gcm_nonce(nonce)?, Payload { msg: encrypted, aad })
        .map(Zeroizing::new)
        .map_err(|_| bad_decrypt())
}

/// Standard padded base64.
pub fn b64_encode(data: &[u8]) -> String {
    B64.encode(data)
}

/// Decodes standard base64, padded or not.
pub fn b64_decode(text: &str) -> Result<Vec<u8>> {
    B64.decode(text).map_err(|_| Error::invalid_argument("bad base64"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Written by `encryptVault` in vault.crypto.ts with the passphrase "correct horse".
    const FROM_JS: &str = include_str!("testdata/vault-v2.json");

    #[test]
    fn decrypts_a_vault_written_by_the_frontend() {
        let vault = parse(&serde_json::from_str(FROM_JS).unwrap()).unwrap();
        let content = decrypt(&vault, "correct horse", &mut None).unwrap();
        assert_eq!(content["secrets"][0]["value"], "hunter2");
    }

    #[test]
    fn wrong_passphrase_is_bad_decrypt() {
        let vault = parse(&serde_json::from_str(FROM_JS).unwrap()).unwrap();
        assert_eq!(decrypt(&vault, "wrong", &mut None).unwrap_err().kind, "bad_decrypt");
    }

    #[test]
    fn tampered_header_is_bad_decrypt() {
        let mut value: serde_json::Value = serde_json::from_str(FROM_JS).unwrap();
        value["kdf"]["iterations"] = json!(3);
        let vault = parse(&value).unwrap();
        assert_eq!(decrypt(&vault, "correct horse", &mut None).unwrap_err().kind, "bad_decrypt");
    }

    #[test]
    fn rejects_format_1_and_out_of_bounds_parameters() {
        assert_eq!(parse(&json!({ "version": 1 })).unwrap_err().kind, "unsupported_format");
        let mut value: serde_json::Value = serde_json::from_str(FROM_JS).unwrap();
        value["kdf"]["memory"] = json!(MAX_MEMORY + 1);
        assert_eq!(parse(&value).unwrap_err().kind, "bad_decrypt");
    }

    #[test]
    fn round_trip_reuses_salt_only_with_the_cached_key() {
        let content = json!({ "config": null, "secrets": [{ "type": "t", "key": {}, "value": "v" }] });
        let mut cache = None;
        let first = encrypt(&content, "pw", None, &mut cache).unwrap();
        let second = encrypt(&content, "pw", Some(&first), &mut cache).unwrap();
        assert_eq!(first.kdf.salt, second.kdf.salt);
        assert_ne!(first.nonce, second.nonce);
        assert_eq!(decrypt(&second, "pw", &mut None).unwrap(), content);
        // Another session (no cached key for this salt) draws a new salt
        let third = encrypt(&content, "pw", Some(&first), &mut None).unwrap();
        assert_ne!(first.kdf.salt, third.kdf.salt);
    }

    #[test]
    fn seal_and_open() {
        let key = [7u8; 32];
        let sealed = seal(&key, b"secret", b"aad").unwrap();
        assert_eq!(&*open(&key, &sealed, b"aad").unwrap(), b"secret");
        assert!(open(&key, &sealed, b"other").is_err());
        assert!(open(&[8u8; 32], &sealed, b"aad").is_err());
    }
}
