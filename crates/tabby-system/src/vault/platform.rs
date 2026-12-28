//! The OS side: store the passphrase so that only a successful biometric prompt gets it back.
//! `enroll` returns the record saved in `vault-biometric.json`; `unlock` takes it back.

use serde::Serialize;
#[allow(unused_imports)]
use tabby_stream::{Error, Result};
#[allow(unused_imports)]
use zeroize::Zeroizing;

/// The OS prompt that releases the passphrase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Method {
    WindowsHello,
    TouchId,
}

pub use imp::{delete, enroll, method, unlock};

#[allow(dead_code)]
fn cancelled() -> Error {
    Error::new("cancelled", "the biometric prompt was cancelled")
}

#[cfg(windows)]
mod imp {
    //! A Windows Hello key credential signs a stored random challenge; the signature (PKCS#1 v1.5,
    //! so deterministic) is the input to HKDF for the key that seals the passphrase. Every signature
    //! needs the Windows Hello prompt.

    use super::*;
    use crate::vault::{crypto, stale};
    use hkdf::Hkdf;
    use sha2::Sha256;
    use windows::core::{Array, HSTRING};
    use windows::Security::Credentials::{
        KeyCredential, KeyCredentialCreationOption, KeyCredentialManager, KeyCredentialStatus,
    };
    use windows::Security::Cryptography::CryptographicBuffer;

    // Tests never touch the real enrolment
    const KEY_NAME: &str = if cfg!(test) { "Tabby vault (test)" } else { "Tabby vault" };
    const HKDF_INFO: &[u8] = b"tabby vault biometric v1";
    const SEAL_AAD: &[u8] = b"tabby vault biometric v1 windows-hello";

    fn win(e: windows::core::Error) -> Error {
        Error::other(format!("Windows Hello: {}", e.message()))
    }

    fn check(status: KeyCredentialStatus) -> Result<()> {
        match status {
            KeyCredentialStatus::Success => Ok(()),
            KeyCredentialStatus::UserCanceled | KeyCredentialStatus::UserPrefersPassword => Err(cancelled()),
            KeyCredentialStatus::NotFound => Err(stale("the Windows Hello key no longer exists")),
            KeyCredentialStatus::SecurityDeviceLocked => {
                Err(Error::new("locked_out", "Windows Hello is locked after too many attempts"))
            }
            other => Err(Error::other(format!("Windows Hello failed ({})", other.0))),
        }
    }

    pub fn method() -> Option<Method> {
        let supported = KeyCredentialManager::IsSupportedAsync().ok()?.join().ok()?;
        supported.then_some(Method::WindowsHello)
    }

    /// The prompt of a desktop app can open behind its window; bring it forward when it appears.
    fn raise_prompt() {
        use windows::core::w;
        use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow};
        std::thread::spawn(|| {
            for _ in 0..50 {
                std::thread::sleep(std::time::Duration::from_millis(100));
                // SAFETY: plain Win32 calls on a window handle owned by the system
                if let Ok(hwnd) = unsafe { FindWindowW(w!("Credential Dialog Xaml Host"), None) } {
                    let _ = unsafe { SetForegroundWindow(hwnd) };
                    return;
                }
            }
        });
    }

    fn wrapping_key(credential: &KeyCredential, challenge: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
        raise_prompt();
        let data = CryptographicBuffer::CreateFromByteArray(challenge).map_err(win)?;
        let result = credential.RequestSignAsync(&data).map_err(win)?.join().map_err(win)?;
        check(result.Status().map_err(win)?)?;
        let mut signature = Array::<u8>::new();
        CryptographicBuffer::CopyToByteArray(&result.Result().map_err(win)?, &mut signature).map_err(win)?;
        let signature = Zeroizing::new(signature.to_vec());
        let mut key = Zeroizing::new([0u8; 32]);
        Hkdf::<Sha256>::new(Some(challenge), &signature)
            .expand(HKDF_INFO, key.as_mut())
            .map_err(|e| Error::other(e.to_string()))?;
        Ok(key)
    }

    pub fn enroll(passphrase: &str) -> Result<serde_json::Value> {
        raise_prompt();
        let created = KeyCredentialManager::RequestCreateAsync(&HSTRING::from(KEY_NAME), KeyCredentialCreationOption::ReplaceExisting)
            .map_err(win)?
            .join()
            .map_err(win)?;
        check(created.Status().map_err(win)?)?;
        let mut challenge = [0u8; 32];
        getrandom::fill(&mut challenge).map_err(|e| Error::other(e.to_string()))?;
        let key = wrapping_key(&created.Credential().map_err(win)?, &challenge)?;
        let sealed = crypto::seal(&key, passphrase.as_bytes(), SEAL_AAD)?;
        Ok(serde_json::json!({
            "version": 1,
            "method": "windows-hello",
            "key": KEY_NAME,
            "challenge": crypto::b64_encode(&challenge),
            "sealed": crypto::b64_encode(&sealed),
        }))
    }

    pub fn unlock(record: &serde_json::Value) -> Result<Zeroizing<String>> {
        let field = |name: &str| {
            record[name]
                .as_str()
                .ok_or_else(|| stale("the biometric enrolment is unreadable"))
                .and_then(|s| crypto::b64_decode(s).map_err(|_| stale("the biometric enrolment is unreadable")))
        };
        if record["method"] != "windows-hello" {
            return Err(stale("biometric unlock was set up with another method"));
        }
        let (challenge, sealed) = (field("challenge")?, field("sealed")?);
        let opened = KeyCredentialManager::OpenAsync(&HSTRING::from(KEY_NAME))
            .map_err(win)?
            .join()
            .map_err(win)?;
        check(opened.Status().map_err(win)?)?;
        let key = wrapping_key(&opened.Credential().map_err(win)?, &challenge)?;
        let plain = crypto::open(&key, &sealed, SEAL_AAD)
            .map_err(|_| stale("the Windows Hello key changed since biometric unlock was set up"))?;
        String::from_utf8(plain.to_vec())
            .map(Zeroizing::new)
            .map_err(|_| stale("the biometric enrolment is unreadable"))
    }

    pub fn delete() -> Result<()> {
        // A key without its sealed record opens nothing; a missing key is not an error
        if let Ok(op) = KeyCredentialManager::DeleteAsync(&HSTRING::from(KEY_NAME)) {
            let _ = op.join();
        }
        Ok(())
    }
}

/// Shows real prompts, so only with `TABBY_TEST_BIOMETRIC=1`:
/// `cargo test -p tabby-system --lib biometric_round_trip -- --nocapture`
#[cfg(test)]
mod tests {
    #[test]
    fn biometric_round_trip() {
        if std::env::var("TABBY_TEST_BIOMETRIC").as_deref() != Ok("1") || super::method().is_none() {
            return;
        }
        let record = super::enroll("pässphrase").expect("enroll");
        let passphrase = super::unlock(&record).expect("unlock");
        assert_eq!(passphrase.as_str(), "pässphrase");
        super::delete().unwrap();
        assert_eq!(super::unlock(&record).unwrap_err().kind, "stale");
    }
}

#[cfg(target_os = "macos")]
mod imp {
    //! A generic password in the data protection keychain whose access control requires Touch ID
    //! with the currently enrolled fingers; securityd shows the prompt on read.

    use super::*;
    use crate::vault::stale;
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::string::{CFString, CFStringRef};
    use security_framework::access_control::{ProtectionMode, SecAccessControl};
    use security_framework::passwords::{
        delete_generic_password_options, generic_password, set_generic_password_options,
    };
    use security_framework::passwords_options::{AccessControlOptions, PasswordOptions};

    const SERVICE: &str = "com.silentspud.tabby.vault";
    const ACCOUNT: &str = "biometric-passphrase";

    const ERR_USER_CANCELED: i32 = -128;
    const ERR_AUTH_FAILED: i32 = -25293;
    const ERR_ITEM_NOT_FOUND: i32 = -25300;
    const ERR_INTERACTION_NOT_ALLOWED: i32 = -25308;
    const ERR_MISSING_ENTITLEMENT: i32 = -34018;

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        static kSecUseAuthenticationUI: CFStringRef;
        static kSecUseAuthenticationUIFail: CFStringRef;
        static kSecUseOperationPrompt: CFStringRef;
    }

    fn options() -> PasswordOptions {
        let mut options = PasswordOptions::new_generic_password(SERVICE, ACCOUNT);
        options.use_protected_keychain();
        options
    }

    #[allow(deprecated)] // `query` is the only way to add keys the crate has no setter for
    fn push(options: &mut PasswordOptions, key: CFStringRef, value: CFType) {
        // SAFETY: `key` is one of the Security framework's static constants
        options.query.push((unsafe { CFString::wrap_under_get_rule(key) }, value));
    }

    fn can_use_biometrics() -> bool {
        use objc2_local_authentication::{LAContext, LAPolicy};
        // SAFETY: a fresh LAContext, queried without UI
        unsafe { LAContext::new().canEvaluatePolicy_error(LAPolicy::DeviceOwnerAuthenticationWithBiometrics).is_ok() }
    }

    /// Whether this build may use the data protection keychain: without the
    /// `keychain-access-groups` entitlement every query fails with errSecMissingEntitlement.
    fn keychain_entitled() -> bool {
        let mut query = options();
        // SAFETY: Security framework constants
        push(&mut query, unsafe { kSecUseAuthenticationUI }, unsafe {
            CFString::wrap_under_get_rule(kSecUseAuthenticationUIFail).into_CFType()
        });
        match generic_password(query) {
            Err(e) => e.code() != ERR_MISSING_ENTITLEMENT,
            Ok(_) => true,
        }
    }

    pub fn method() -> Option<Method> {
        (can_use_biometrics() && keychain_entitled()).then_some(Method::TouchId)
    }

    fn sec(e: security_framework::base::Error) -> Error {
        match e.code() {
            ERR_USER_CANCELED => cancelled(),
            ERR_ITEM_NOT_FOUND => stale("the Touch ID keychain item is gone (fingerprints changed?)"),
            ERR_AUTH_FAILED => Error::new("failed", "Touch ID did not recognize the fingerprint"),
            ERR_INTERACTION_NOT_ALLOWED => Error::new("failed", "Touch ID is not available right now"),
            ERR_MISSING_ENTITLEMENT => Error::unsupported("this build of Tabby can't use the data protection keychain"),
            _ => Error::other(format!("keychain: {e}")),
        }
    }

    pub fn enroll(passphrase: &str) -> Result<serde_json::Value> {
        let _ = delete_generic_password_options(options());
        let access = SecAccessControl::create_with_protection(
            Some(ProtectionMode::AccessibleWhenPasscodeSetThisDeviceOnly),
            AccessControlOptions::BIOMETRY_CURRENT_SET.bits(),
        )
        .map_err(sec)?;
        let mut item = options();
        item.set_access_control(access);
        item.set_label("Tabby vault (Touch ID)");
        set_generic_password_options(passphrase.as_bytes(), item).map_err(sec)?;
        Ok(serde_json::json!({ "version": 1, "method": "touch-id" }))
    }

    pub fn unlock(record: &serde_json::Value) -> Result<Zeroizing<String>> {
        if record["method"] != "touch-id" {
            return Err(stale("biometric unlock was set up with another method"));
        }
        let mut query = options();
        // SAFETY: Security framework constant
        push(&mut query, unsafe { kSecUseOperationPrompt }, CFString::new("unlock the vault").into_CFType());
        let data = Zeroizing::new(generic_password(query).map_err(sec)?);
        String::from_utf8(data.to_vec())
            .map(Zeroizing::new)
            .map_err(|_| stale("the keychain item is unreadable"))
    }

    pub fn delete() -> Result<()> {
        match delete_generic_password_options(options()) {
            Err(e) if e.code() != ERR_ITEM_NOT_FOUND => Err(sec(e)),
            _ => Ok(()),
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    //! Linux and the rest: nothing releases a key only after a fingerprint match.

    use super::*;

    pub fn method() -> Option<Method> {
        None
    }

    pub fn enroll(_: &str) -> Result<serde_json::Value> {
        Err(Error::unsupported("biometric unlock is not available on this platform"))
    }

    pub fn unlock(_: &serde_json::Value) -> Result<Zeroizing<String>> {
        Err(Error::unsupported("biometric unlock is not available on this platform"))
    }

    pub fn delete() -> Result<()> {
        Ok(())
    }
}
