const SERVICE: &str = "com.rebeccazhou.todo.granola";

fn validate_account(account: &str) -> Result<(), String> {
    if account.is_empty()
        || account == "local"
        || account.len() > 128
        || !account
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("Sign in to Todo before saving your Granola key.".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn read_key(service: &str, account: &str) -> Result<Option<String>, String> {
    use security_framework::passwords::{generic_password, PasswordOptions};
    match generic_password(PasswordOptions::new_generic_password(service, account)) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| "The saved Granola key could not be read. Save it again.".into()),
        // errSecItemNotFound: no saved credential is a normal first-run state.
        Err(error) if error.code() == -25300 => Ok(None),
        Err(_) => Err(
            "macOS Keychain could not be opened. Unlock your login keychain and try again.".into(),
        ),
    }
}

#[cfg(target_os = "macos")]
fn write_key(service: &str, account: &str, api_key: &str) -> Result<(), String> {
    security_framework::passwords::set_generic_password(service, account, api_key.as_bytes())
        .map_err(|_| "The key could not be saved in macOS Keychain. Unlock your login keychain and try again.".into())
}

#[cfg(target_os = "macos")]
fn delete_key(service: &str, account: &str) -> Result<(), String> {
    match security_framework::passwords::delete_generic_password(service, account) {
        Ok(()) => Ok(()),
        Err(error) if error.code() == -25300 => Ok(()),
        Err(_) => Err("The saved key could not be removed from macOS Keychain. Try again.".into()),
    }
}

#[tauri::command]
pub async fn granola_key_load(account: String) -> Result<Option<String>, String> {
    validate_account(&account)?;
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || read_key(SERVICE, &account))
            .await
            .map_err(|_| "Could not read the saved Granola key.".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(None)
    }
}

#[tauri::command]
pub async fn granola_key_save(account: String, api_key: String) -> Result<(), String> {
    validate_account(&account)?;
    let api_key = api_key.trim().to_owned();
    if api_key.is_empty() || api_key.len() > 4096 {
        return Err("Paste a valid Granola API key first.".into());
    }
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || write_key(SERVICE, &account, &api_key))
            .await
            .map_err(|_| "Could not save the Granola key.".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err("Persistent key storage is available in the Mac app.".into())
    }
}

#[tauri::command]
pub async fn granola_key_clear(account: String) -> Result<(), String> {
    validate_account(&account)?;
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || delete_key(SERVICE, &account))
            .await
            .map_err(|_| "Could not clear the saved Granola key.".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsigned_or_invalid_accounts() {
        for account in ["", "local", "../another-account", "contains spaces"] {
            assert!(validate_account(account).is_err());
        }
        assert!(validate_account("20000000-0000-0000-0000-000000000001").is_ok());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "Writes an isolated temporary test credential to the login Keychain"]
    fn keychain_roundtrip() {
        let service = "com.rebeccazhou.todo.granola.tests";
        let account = format!("roundtrip-{}", std::process::id());
        assert!(read_key(service, &account).unwrap().is_none());
        write_key(service, &account, "test-value-one").unwrap();
        assert_eq!(
            read_key(service, &account).unwrap().as_deref(),
            Some("test-value-one")
        );
        write_key(service, &account, "test-value-two").unwrap();
        assert_eq!(
            read_key(service, &account).unwrap().as_deref(),
            Some("test-value-two")
        );
        delete_key(service, &account).unwrap();
        assert!(read_key(service, &account).unwrap().is_none());
        delete_key(service, &account).unwrap();
    }
}
