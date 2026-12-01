use anyhow::{Context, Result};
use keyring::Entry;
use serde::{Deserialize, Serialize};

const SERVICE: &str = "quyan";
const USERNAME: &str = "default";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthType {
    OAuth,
    Device,
    Jwt,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Credentials {
    #[serde(default)]
    pub auth_type: Option<AuthType>,
    #[serde(default)]
    pub server_origin: Option<String>,
    #[serde(default)]
    pub expires_at: Option<i64>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub access_key: Option<String>,
    pub relay_token: Option<String>,
    #[serde(default)]
    pub relay_token_id: Option<String>,
    pub product_key: Option<String>,
    pub replay_session_id: Option<String>,
    pub replay_signing_key: Option<String>,
}

impl Credentials {
    pub fn replace_account(&mut self, account: &Credentials) {
        self.access_token = account.access_token.clone();
        self.refresh_token = account.refresh_token.clone();
        self.auth_type = account.auth_type;
        self.server_origin = account.server_origin.clone();
        self.expires_at = account.expires_at;
        self.replay_session_id = None;
        self.replay_signing_key = None;
    }
    pub fn clear_account(&mut self) {
        self.replace_account(&Self::default());
    }
    pub fn is_oauth(&self) -> bool {
        matches!(self.auth_type, Some(AuthType::OAuth | AuthType::Device))
            || (self.auth_type.is_none()
                && self
                    .access_token
                    .as_deref()
                    .is_some_and(|s| s.starts_with("oat_")))
    }
}

pub trait CredentialStore: Send + Sync {
    fn load(&self) -> Result<Credentials>;
    fn save(&self, value: &Credentials) -> Result<()>;
}
pub struct SystemCredentialStore;
impl CredentialStore for SystemCredentialStore {
    fn load(&self) -> Result<Credentials> {
        load()
    }
    fn save(&self, value: &Credentials) -> Result<()> {
        save(value)
    }
}

pub fn load() -> Result<Credentials> {
    let entry = Entry::new(SERVICE, USERNAME).context("failed to open system keyring")?;
    match entry.get_password() {
        Ok(value) => Ok(serde_json::from_str(&value).context("invalid Quyan credentials")?),
        Err(keyring::Error::NoEntry) => Ok(Credentials::default()),
        Err(error) => Err(error).context("failed to read Quyan credentials"),
    }
}

pub fn save(credentials: &Credentials) -> Result<()> {
    let entry = Entry::new(SERVICE, USERNAME).context("failed to open system keyring")?;
    entry
        .set_password(&serde_json::to_string(credentials)?)
        .context("failed to save Quyan credentials")
}

pub fn clear() -> Result<()> {
    let entry = Entry::new(SERVICE, USERNAME).context("failed to open system keyring")?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error).context("failed to clear Quyan credentials"),
    }
}

pub fn classify(value: &str) -> &'static str {
    if value.starts_with("sk-ak-") || value.starts_with("ak_") {
        "access-key"
    } else if value.starts_with("sk-rlt-") || value.starts_with("rlt_") {
        "relay-token"
    } else if value.starts_with("sk-dpk-") || value.starts_with("dpk_") {
        "product-key"
    } else if value.starts_with("sk-dk-") || value.starts_with("dk_") {
        "project-key"
    } else if value.starts_with("sk-ojqa-") || value.starts_with("ojqa_") {
        "oj-api-key"
    } else {
        "unknown"
    }
}

/// Masks a credential for display, mirroring the shared contract in
/// `packages/shared/src/mask.ts`: values that are too short render as a fixed
/// placeholder, otherwise the head and tail are kept with an ellipsis between.
pub fn mask(value: &str) -> String {
    if value.len() <= 8 {
        return "********".into();
    }
    format!(
        "{}...{}",
        &value[..value.len().min(7)],
        &value[value.len() - 4..]
    )
}

#[cfg(test)]
mod tests {
    use super::{classify, mask};

    #[test]
    fn classifies_credential_boundaries() {
        assert_eq!(classify("sk-ak-test"), "access-key");
        assert_eq!(classify("ak_test"), "access-key");
        assert_eq!(classify("sk-rlt-test"), "relay-token");
        assert_eq!(classify("rlt_test"), "relay-token");
        assert_eq!(classify("sk-dpk-test"), "product-key");
        assert_eq!(classify("dpk_test"), "product-key");
        assert_eq!(classify("secret"), "unknown");
    }

    #[test]
    fn masks_secrets() {
        assert_eq!(mask("sk-rlt-1234567890"), "sk-rlt-...7890");
        assert_eq!(mask("short"), "********");
    }
}
