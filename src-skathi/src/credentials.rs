//! Secrets kept by the system for this user: the macOS login keychain (a generic password) and the
//! Windows Credential Manager (a generic credential). The OpenSubtitles session and, when the viewer
//! asks for it, the password (`opensubtitles.rs`).
//!
//! Version 1 keeps the same two items through the `keyring` crate. Here they are written with what
//! the crate already links (`security-framework` under Skathi on macOS, `windows-sys` on Windows), so
//! the port adds no crate; the items are version 2's own, under its identifier
//! (`app.frameplayer2.<service>`), and nothing of version 1's is read.
//!
//! Every call here may block: on macOS a read can put the system's prompt on screen (a development
//! build gets one whenever its signature changes). Callers run it on the blocking pool, never on the
//! page's thread. A test build keeps the items in memory and touches neither store.

/// The service an item is filed under: the app's identifier and what it is for. A run with a data
/// folder of its own (`FPUI_DATA_DIR`: a test run, an isolated development run) files its items
/// under a service of its own as well, named after that folder, so it never reads or replaces the
/// installed player's sign-in.
fn service(of: &str) -> String {
    service_for(of, std::env::var_os("FPUI_DATA_DIR").as_deref())
}

fn service_for(of: &str, data_dir: Option<&std::ffi::OsStr>) -> String {
    match data_dir {
        Some(dir) => {
            // FNV-1a: the same folder gives the same service from one build to the next.
            let hash = dir.as_encoded_bytes().iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x100_0000_01b3));
            format!("{}.{of}.run-{hash:016x}", crate::commands::APP_ID)
        }
        None => format!("{}.{of}", crate::commands::APP_ID),
    }
}

/// The secret filed under `service` / `account`, or `None` where there is none.
pub fn get(of: &str, account: &str) -> Result<Option<String>, String> {
    imp::get(&service(of), account)
}

pub fn set(of: &str, account: &str, secret: &str) -> Result<(), String> {
    imp::set(&service(of), account, secret)
}

/// Removes the item; one that was not there is not an error.
pub fn delete(of: &str, account: &str) -> Result<(), String> {
    imp::delete(&service(of), account)
}

#[cfg(all(target_os = "macos", not(test)))]
mod imp {
    use security_framework::passwords;

    /// `errSecItemNotFound`.
    const NOT_FOUND: i32 = -25300;

    pub fn get(service: &str, account: &str) -> Result<Option<String>, String> {
        match passwords::get_generic_password(service, account) {
            Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|e| e.to_string()),
            Err(e) if e.code() == NOT_FOUND => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set(service: &str, account: &str, secret: &str) -> Result<(), String> {
        passwords::set_generic_password(service, account, secret.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn delete(service: &str, account: &str) -> Result<(), String> {
        match passwords::delete_generic_password(service, account) {
            Err(e) if e.code() != NOT_FOUND => Err(e.to_string()),
            _ => Ok(()),
        }
    }
}

#[cfg(all(windows, not(test)))]
mod imp {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// One credential per item, named after both halves: the Credential Manager has no second key.
    fn target(service: &str, account: &str) -> Vec<u16> {
        wide(&format!("{service}/{account}"))
    }

    fn last_error() -> String {
        // SAFETY: reads the calling thread's last error, nothing else.
        let code = unsafe { GetLastError() };
        std::io::Error::from_raw_os_error(code as i32).to_string()
    }

    pub fn get(service: &str, account: &str) -> Result<Option<String>, String> {
        let name = target(service, account);
        let mut found: *mut CREDENTIALW = std::ptr::null_mut();
        // SAFETY: `name` is a NUL-terminated UTF-16 string that outlives the call; on success the
        // system hands back a buffer it owns, read once below and released with `CredFree`.
        let ok = unsafe { CredReadW(name.as_ptr(), CRED_TYPE_GENERIC, 0, &mut found) };
        if ok == 0 {
            // SAFETY: as in `last_error`.
            return if unsafe { GetLastError() } == ERROR_NOT_FOUND { Ok(None) } else { Err(last_error()) };
        }
        // SAFETY: `found` is the credential the call returned; its blob is `CredentialBlobSize` bytes.
        let bytes = unsafe {
            let cred = &*found;
            let blob = if cred.CredentialBlob.is_null() || cred.CredentialBlobSize == 0 {
                Vec::new()
            } else {
                std::slice::from_raw_parts(cred.CredentialBlob, cred.CredentialBlobSize as usize).to_vec()
            };
            CredFree(found as *const _);
            blob
        };
        String::from_utf8(bytes).map(Some).map_err(|e| e.to_string())
    }

    pub fn set(service: &str, account: &str, secret: &str) -> Result<(), String> {
        let mut name = target(service, account);
        let mut user = wide(account);
        let mut blob = secret.as_bytes().to_vec();
        let cred = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: name.as_mut_ptr(),
            UserName: user.as_mut_ptr(),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            // This machine only: a session token or a password does not follow a roaming profile.
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // SAFETY: every pointer in `cred` points into a buffer above that lives past the call, which
        // copies what it keeps.
        let ok = unsafe { CredWriteW(&cred, 0) };
        if ok == 0 {
            Err(last_error())
        } else {
            Ok(())
        }
    }

    pub fn delete(service: &str, account: &str) -> Result<(), String> {
        let name = target(service, account);
        // SAFETY: `name` is a NUL-terminated UTF-16 string that outlives the call.
        let ok = unsafe { CredDeleteW(name.as_ptr(), CRED_TYPE_GENERIC, 0) };
        // SAFETY: as in `last_error`.
        if ok == 0 && unsafe { GetLastError() } != ERROR_NOT_FOUND {
            Err(last_error())
        } else {
            Ok(())
        }
    }
}

/// A test run keeps its secrets in memory: no test may put a keychain prompt on screen or leave an
/// item in a developer's keychain.
#[cfg(test)]
mod imp {
    use std::collections::HashMap;
    use std::sync::Mutex;

    static ITEMS: Mutex<Option<HashMap<(String, String), String>>> = Mutex::new(None);

    fn with<R>(f: impl FnOnce(&mut HashMap<(String, String), String>) -> R) -> R {
        let mut items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
        f(items.get_or_insert_with(HashMap::new))
    }

    pub fn get(service: &str, account: &str) -> Result<Option<String>, String> {
        Ok(with(|m| m.get(&(service.into(), account.into())).cloned()))
    }

    pub fn set(service: &str, account: &str, secret: &str) -> Result<(), String> {
        with(|m| m.insert((service.into(), account.into()), secret.into()));
        Ok(())
    }

    pub fn delete(service: &str, account: &str) -> Result<(), String> {
        with(|m| m.remove(&(service.into(), account.into())));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_item_is_kept_replaced_and_removed_under_the_apps_own_service() {
        assert_eq!(service_for("opensubtitles", None), "app.frameplayer2.opensubtitles");
        let run = service_for("opensubtitles", Some(std::ffi::OsStr::new("/runs/a/data")));
        assert!(run.starts_with("app.frameplayer2.opensubtitles.run-") && run.len() == "app.frameplayer2.opensubtitles.run-".len() + 16);
        assert_eq!(run, service_for("opensubtitles", Some(std::ffi::OsStr::new("/runs/a/data"))));
        assert_ne!(run, service_for("opensubtitles", Some(std::ffi::OsStr::new("/runs/b/data"))));
        assert_eq!(get("credentials-test", "a").unwrap(), None);
        set("credentials-test", "a", "one").unwrap();
        set("credentials-test", "a", "two").unwrap();
        assert_eq!(get("credentials-test", "a").unwrap().as_deref(), Some("two"));
        assert_eq!(get("credentials-test", "b").unwrap(), None);
        delete("credentials-test", "a").unwrap();
        delete("credentials-test", "a").unwrap();
        assert_eq!(get("credentials-test", "a").unwrap(), None);
    }
}
