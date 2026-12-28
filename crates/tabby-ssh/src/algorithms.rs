//! `getSupported*` lists and the `preferred` algorithm configuration.

use std::borrow::Cow;

use russh::keys::Algorithm;
use russh::{Preferred, cipher, compression, kex, mac};
use serde::{Deserialize, Serialize};

/// Algorithm names a profile may list.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SupportedAlgorithms {
    pub ciphers: Vec<String>,
    pub kex: Vec<String>,
    pub macs: Vec<String>,
    pub compression: Vec<String>,
    pub key_types: Vec<String>,
}

/// Everything this build of russh implements, not only what is enabled by default.
pub fn supported() -> SupportedAlgorithms {
    SupportedAlgorithms {
        ciphers: cipher::ALL_CIPHERS
            .iter()
            .map(|n| n.as_ref().to_string())
            .collect(),
        kex: kex::ALL_KEX_ALGORITHMS
            .iter()
            .map(|n| n.as_ref().to_string())
            .collect(),
        macs: mac::ALL_MAC_ALGORITHMS
            .iter()
            .map(|n| n.as_ref().to_string())
            .collect(),
        compression: compression::ALL_COMPRESSION_ALGORITHMS
            .iter()
            .map(|n| n.as_ref().to_string())
            .collect(),
        key_types: russh::keys::key::ALL_KEY_TYPES
            .iter()
            .map(|a| a.as_str().to_string())
            .collect(),
    }
}

/// `Config.preferred` of the npm API.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreferredConfig {
    pub ciphers: Option<Vec<String>>,
    pub kex: Option<Vec<String>>,
    pub key: Option<Vec<String>>,
    pub mac: Option<Vec<String>>,
    pub compression: Option<Vec<String>>,
}

/// Unknown names are dropped; an empty or missing list keeps russh's default.
pub fn preferred(cfg: &PreferredConfig) -> Preferred {
    let mut p = Preferred::default();
    if let Some(mut list) = names::<kex::Name>(&cfg.kex) {
        // Not real algorithms, so not in the supported list (and tabby-ssh filters
        // its preferences by that list), but russh only advertises them when they
        // are preferred: `ext-info-c` brings `server-sig-algs` (rsa-sha2 auth) and
        // strict kex is the Terrapin countermeasure.
        for marker in [
            kex::EXTENSION_SUPPORT_AS_CLIENT,
            kex::EXTENSION_OPENSSH_STRICT_KEX_AS_CLIENT,
        ] {
            if !list.contains(&marker) {
                list.push(marker);
            }
        }
        p.kex = Cow::Owned(list);
    }
    if let Some(list) = names::<cipher::Name>(&cfg.ciphers) {
        p.cipher = Cow::Owned(list);
    }
    if let Some(list) = names::<mac::Name>(&cfg.mac) {
        p.mac = Cow::Owned(list);
    }
    if let Some(list) = names::<compression::Name>(&cfg.compression) {
        p.compression = Cow::Owned(list);
    }
    if let Some(list) = &cfg.key {
        let keys: Vec<Algorithm> = list
            .iter()
            .filter_map(|s| Algorithm::new(s).ok())
            .collect();
        if !keys.is_empty() {
            p.key = Cow::Owned(keys);
        }
    }
    p
}

fn names<'a, N>(list: &'a Option<Vec<String>>) -> Option<Vec<N>>
where
    N: TryFrom<&'a str>,
{
    let out: Vec<N> = list
        .as_ref()?
        .iter()
        .filter_map(|s| N::try_from(s.as_str()).ok())
        .collect();
    (!out.is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_are_populated() {
        let s = supported();
        assert!(s.ciphers.iter().any(|c| c == "chacha20-poly1305@openssh.com"));
        assert!(s.kex.iter().any(|c| c == "curve25519-sha256"));
        assert!(s.macs.iter().any(|c| c == "hmac-sha2-256"));
        assert!(s.compression.iter().any(|c| c == "none"));
        assert!(s.key_types.iter().any(|c| c == "ssh-ed25519"));
    }

    /// The TS shim ships the same lists so that `getSupported*()` can stay synchronous.
    #[test]
    fn ts_shim_lists_match() {
        let src = include_str!("../../../plugins/tabby-tauri/src/russh/supportedAlgorithms.ts");
        let json = &src[src.find("} = {").unwrap() + 4..=src.rfind('}').unwrap()];
        let ts: serde_json::Value = serde_json::from_str(json).unwrap();
        let rust = serde_json::to_value(supported()).unwrap();
        assert!(
            ts == rust,
            "the object in plugins/tabby-tauri/src/russh/supportedAlgorithms.ts is out of date; it should be:\n{}",
            serde_json::to_string_pretty(&rust).unwrap()
        );
    }

    #[test]
    fn preferred_filters_unknown_names() {
        let p = preferred(&PreferredConfig {
            ciphers: Some(vec!["nope".into(), "aes128-ctr".into()]),
            kex: Some(vec!["bogus".into()]),
            key: Some(vec!["rsa-sha2-256".into(), "ssh-ed25519".into()]),
            mac: None,
            compression: Some(vec!["none".into()]),
        });
        assert_eq!(p.cipher.len(), 1);
        assert_eq!(p.kex, Preferred::default().kex);
        assert_eq!(p.key.len(), 2);
        let p = preferred(&PreferredConfig {
            kex: Some(vec!["curve25519-sha256".into()]),
            ..Default::default()
        });
        let kex: Vec<&str> = p.kex.iter().map(|k| k.as_ref()).collect();
        assert_eq!(
            kex,
            ["curve25519-sha256", "ext-info-c", "kex-strict-c-v00@openssh.com"]
        );
    }
}
