# Biometric vault unlock

Unlocking the vault with Windows Hello or Touch ID instead of typing the master passphrase
(upstream [Eugeny/tabby#10256](https://github.com/Eugeny/tabby/issues/10256)).

## Goal and threat model

The secret that opens the vault is released by the operating system only after a successful
Windows Hello or Touch ID check. A process running as the user (another program, or a Tabby plugin
in the web view) can start an unlock, but it cannot get the secret without the OS prompt being shown
and approved.

Out of scope, as they are for the typed passphrase today:

* Code that is already trusted while the vault is open. Plugins run in the web view next to
  `VaultService` and can read secrets from an unlocked vault, or draw a fake unlock dialog.
* A debugger or memory reader running as the user while Tabby holds the unlocked key.
* An attacker who can approve the prompt (knows the Windows Hello PIN, or has an enrolled finger).

### What went wrong in upstream PR #10973

[Eugeny/tabby#10973](https://github.com/Eugeny/tabby/pull/10973) stored the passphrase encrypted with
Electron's `safeStorage` (a key the OS hands to any process of the user without a prompt) and called
`systemPreferences.promptTouchID()` in the renderer before asking the main process to decrypt.
The Touch ID check and the decryption were separate steps: the reviewer showed that any plugin
could read the ciphertext from `localStorage` and call the decrypt IPC directly, getting the
passphrase silently. The fix both sides agreed on was to have macOS itself enforce Touch ID on the
read, which needs native code.

This design never stores the secret under a key that the OS releases without the prompt. Showing
the prompt is not a check Tabby performs; it is the only way to obtain the key material.

## The secret

The biometric store holds the **master passphrase**, not the derived AES key. The Argon2id salt
changes whenever the KDF parameters are raised or a format 1 vault is upgraded, and a stored
passphrase keeps working across those re-keys.

The passphrase never goes back to the web view. Rust decrypts the vault itself (format 2:
Argon2id + AES-256-GCM, the same construction as `plugins/tabby-core/src/services/vault.crypto.ts`) and keeps
the passphrase in a per-window session that expires after the "remember for" period the user chose.
While the session lasts, the web view asks Rust to decrypt or re-encrypt the vault and gets only the
vault contents or the new ciphertext. Format 1 vaults are not handled in Rust; the vault is upgraded
to format 2 before enrolling.

## Platforms

### Windows: Windows Hello key credential

`Windows.Security.Credentials.KeyCredentialManager` holds an RSA-2048 key in the user's Windows Hello
container (TPM-backed where there is a TPM). Every use of the private key, `RequestSignAsync`,
shows the Windows Hello prompt (face, fingerprint or PIN); there is no API to sign without it.

* **Enrol** (passphrase required, verified against the current vault in Rust):
  `RequestCreateAsync("Tabby vault", ReplaceExisting)` creates the key (prompt), a random 32-byte
  challenge is signed (prompt; Windows may reuse the first approval), and
  `KEK = HKDF-SHA256(ikm = signature, salt = challenge, info = "tabby vault biometric v1")`.
  The passphrase is sealed with AES-256-GCM under the KEK. The challenge, nonce and ciphertext are
  written to `vault-biometric.json` in the config folder. None of it is secret without the signature.
* **Unlock**: `OpenAsync("Tabby vault")`, sign the stored challenge (prompt), derive the KEK, open
  the passphrase, decrypt the vault.

RSASSA-PKCS1-v1_5 signatures are deterministic, so the same challenge always gives the same
signature and the same KEK. If that ever stopped holding, the GCM tag check would fail, the
enrolment would be dropped, and the passphrase would still open the vault.

This is the construction other password managers use with Windows Hello. **Not** used: a DPAPI blob
(`CryptProtectData` hands the data back to any process of the user without a prompt, which is the
PR #10973 bug again) and `UserConsentVerifier` (a yes/no answer with no key behind it).

Limits that Windows imposes:

* Windows Hello always accepts the PIN as well as biometrics. The PIN is TPM-protected with
  anti-hammering, but it is not a biometric.
* Windows has no equivalent of `biometryCurrentSet`: enrolling another finger or face does not
  invalidate the key. The key is destroyed when Windows Hello is reset or removed (PIN reset, Hello
  turned off), and then unlock reports that enrolment must be redone.
* For a desktop (unpackaged) app the key name is scoped to the user, not to Tabby: another program
  of the user can open the same key, but signing with it still shows the Windows Hello prompt.

### macOS: keychain item gated by Touch ID

A generic password item in the data protection keychain (`kSecUseDataProtectionKeychain`) holding
the passphrase, with a `SecAccessControl` of `kSecAccessControlBiometryCurrentSet` and protection
`kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly`. `securityd` shows the Touch ID prompt on read
and returns the data only after it succeeds. Adding or removing a fingerprint deletes the item, as
does removing the login password, so the next unlock reports that enrolment must be redone.
"This device only" keeps it out of iCloud Keychain and backups.

**Build requirement.** The data protection keychain needs the `keychain-access-groups` entitlement,
which for a Developer ID build needs a provisioning profile embedded in the app. Tabby's macOS
build has neither yet (`build/mac/entitlements.plist`), and adding the entitlement without a profile
stops the app from launching. Until the release build carries both, the keychain returns
`errSecMissingEntitlement` and Tabby reports Touch ID as unavailable instead of offering it.

Not used: the legacy file keychain (it ignores `SecAccessControl`), `LAContext.evaluatePolicy`
followed by a normal keychain read (a UI check in front of an unprotected read, PR #10973 again).
A Secure Enclave key with a CryptoKit `dataRepresentation` saved to a file would avoid the
entitlement, but it needs Swift in the build; it is the fallback if the provisioning profile is not
an option.

### Linux

Out of scope. fprintd and PAM give a yes/no answer; nothing on a stock desktop releases a key only
after a fingerprint match. A TPM2 key with a policy bound to a biometric does not exist there either.
`vault_biometric_status` reports it as unavailable.

## Flows

* **Enrol** (Vault settings, toggle "Unlock with Windows Hello / Touch ID"): the user types the
  master passphrase in a dialog, even when the vault is already unlocked. Rust decrypts the current
  vault with it and refuses a wrong one, then creates the OS-protected item (prompt).
* **Unlock**: the unlock dialog shows a "Unlock with ..." button when enrolled and starts it once
  on open. On success Rust holds a session for the window; the passphrase field stays usable the
  whole time and is the fallback for a cancelled or failed prompt.
* **Passphrase change**, **vault erased**, **disable**: the enrolment is deleted (key credential or
  keychain item, and `vault-biometric.json`), so a stale passphrase is never kept.
* **Stale enrolment** (the vault was replaced by config sync, the passphrase changed in another
  window, fingerprints changed, Windows Hello reset): unlock fails, the enrolment is deleted, and the
  user is told to unlock with the passphrase and enable it again.
* **Lock**: forgetting the passphrase (timer, "Do not remember", exporting a file) also ends the
  Rust session.

## IPC

All commands are on the app's own command router; the web view never sees the passphrase it did not type.

| Command | Does |
| --- | --- |
| `vault_biometric_status` | `{ method: 'windows-hello' \| 'touch-id' \| null, enrolled }`, no prompt |
| `vault_biometric_enroll(passphrase, vault)` | checks the passphrase against `vault`, then creates the protected item (prompt) |
| `vault_biometric_unlock(vault, rememberFor)` | prompt, open the passphrase, check it against `vault`, start the window's session |
| `vault_biometric_disable` | deletes the enrolment |
| `vault_session_decrypt(vault)` | vault contents, using the window's session |
| `vault_session_encrypt(content, previous)` | a new format 2 vault, using the window's session |
| `vault_session_end` | drops the window's session |

Anyone who can call these can trigger the prompt, which is the point: the prompt is the guard.

## Checked against the PR #10973 attack

| Attack | PR #10973 | This design |
| --- | --- | --- |
| Plugin reads the stored ciphertext | `localStorage.vaultBiometrics` | `vault-biometric.json` (Windows) via `fs_read_file`: possible |
| ...and decrypts it without a prompt | `app:safe-storage-decrypt`: yes | needs the Windows Hello signature or the Touch ID-gated keychain read: no |
| Plugin calls the platform API directly | `safeStorage` via `@electron/remote`: no prompt | `KeyCredential.RequestSignAsync` / `SecItemCopyMatching`: prompt shown |
| Plugin calls Tabby's unlock command | n/a | prompt shown; returns nothing, then `vault_session_decrypt` gives the vault contents, not the passphrase |
| Another program of the user | could call `safeStorage`'s keychain item | same as above: prompt shown |
