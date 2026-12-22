//! The main view's decisions as plain functions, so the F-fixes (plan §4.6) are testable without a browser.
use crate::api::types::{Config, RoleOffer, UserUpdate, Version};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VersionChoice {
    pub version: Option<Version>,
    /// The config's own version when the server no longer has it (F1).
    pub missing: Option<String>,
}

/// The config's own version if the server has it, else the newest, remembering what was missing (F1).
pub fn resolve_version(config: &Config, versions: &[Version]) -> VersionChoice {
    let wanted = config.last_used_with_version.as_deref().filter(|v| !v.is_empty());
    match wanted.and_then(|w| versions.iter().find(|v| v.version == w)) {
        Some(found) => VersionChoice { version: Some(found.clone()), missing: None },
        None => VersionChoice { version: versions.first().cloned(), missing: wanted.map(str::to_owned) },
    }
}

/// The user's active config if it still exists, else the first one, else none (F4).
pub fn default_config(configs: &[Config], active: Option<i64>) -> Option<i64> {
    active.filter(|id| configs.iter().any(|c| c.id == *id)).or_else(|| configs.first().map(|c| c.id))
}

fn next_temporary_id(configs: &[Config]) -> i64 {
    configs.iter().map(|c| c.id).min().unwrap_or(0).min(0) - 1
}

/// An anonymous visitor's in-page config. Ids are negative so they can't collide with saved ones.
pub fn new_temporary(configs: &[Config], version: Option<&str>) -> Config {
    let n = configs.iter().filter(|c| c.is_temporary()).count();
    Config {
        id: next_temporary_id(configs),
        name: if n == 0 { tr!("config.temporary") } else { tr!("config.temporary_n", n = n + 1) },
        last_used_with_version: version.map(str::to_owned),
        created_at: String::new(),
        modified_at: String::new(),
    }
}

/// An anonymous duplicate gets its own id and a distinct name (F10).
pub fn temporary_copy(source: &Config, configs: &[Config]) -> Config {
    Config { id: next_temporary_id(configs), name: tr!("config.copy_name", name = source.name), ..source.clone() }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AfterDelete {
    Select(i64),
    /// Nothing left but versions exist: make a fresh config (F4).
    CreateNew,
    Nothing,
}

pub fn after_delete(remaining: &[Config], active: Option<i64>, have_versions: bool) -> AfterDelete {
    match default_config(remaining, active) {
        Some(id) => AfterDelete::Select(id),
        None if have_versions => AfterDelete::CreateNew,
        None => AfterDelete::Nothing,
    }
}

/// Settings → Apply: switching the custom gateway off clears both fields (F9).
pub fn gateway_update(enabled: bool, address: &str, token: &str) -> UserUpdate {
    let address = address.trim();
    if !enabled || address.is_empty() {
        return UserUpdate::default();
    }
    UserUpdate {
        custom_connection_gateway: Some(address.to_owned()),
        custom_connection_gateway_token: Some(token.trim().to_owned()).filter(|t| !t.is_empty()),
    }
}

/// Roles that would raise `current` (F13); none when it's already unlimited.
pub fn raising_offers(current: Option<u32>, offers: &[RoleOffer]) -> Vec<RoleOffer> {
    let Some(current) = current else {
        return Vec::new();
    };
    offers.iter().filter(|o| o.max_connections.is_none_or(|m| m > current)).cloned().collect()
}

/// `"1 connection"`, `"unlimited connections"`.
pub fn limit_text(limit: Option<u32>) -> String {
    match limit {
        None => tr!("limit.unlimited"),
        Some(1) => tr!("limit.one"),
        Some(n) => tr!("limit.many", n = n),
    }
}

/// A shared profile's options as its form shows them: the usual ones in fields, the rest as JSON.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProfileForm {
    pub host: String,
    pub port: String,
    pub user: String,
    pub url: String,
    pub more: String,
}

/// The fields a type has, by option name.
pub fn profile_fields(kind: &str) -> &'static [&'static str] {
    match kind {
        "ssh" => &["host", "port", "user"],
        "telnet" => &["host", "port"],
        _ => &["url"],
    }
}

pub fn split_profile_options(kind: &str, options: &serde_json::Map<String, serde_json::Value>) -> ProfileForm {
    let mut more = options.clone();
    let mut take = |name: &str| match more.remove(name) {
        Some(serde_json::Value::String(s)) => s,
        Some(v) => v.to_string(),
        None => String::new(),
    };
    let mut form = ProfileForm::default();
    for field in profile_fields(kind) {
        let value = take(field);
        match *field {
            "host" => form.host = value,
            "port" => form.port = value,
            "user" => form.user = value,
            _ => form.url = value,
        }
    }
    if !more.is_empty() {
        form.more = serde_json::to_string_pretty(&more).unwrap_or_default();
    }
    form
}

/// The reverse, or what to tell the administrator. Fields the type lacks are dropped; the server checks the rest.
pub fn join_profile_options(
    kind: &str,
    form: &ProfileForm,
) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let mut options = match form.more.trim() {
        "" => serde_json::Map::new(),
        more => serde_json::from_str(more).map_err(|_| tr!("admin.profiles.more_invalid"))?,
    };
    for field in profile_fields(kind) {
        let value = match *field {
            "host" => &form.host,
            "port" => &form.port,
            "user" => &form.user,
            _ => &form.url,
        }
        .trim();
        if value.is_empty() {
            continue;
        }
        let value = if *field == "port" {
            value.parse::<u16>().ok().filter(|p| *p > 0).ok_or_else(|| tr!("admin.profiles.port_invalid"))?.into()
        } else {
            value.into()
        };
        options.insert((*field).to_owned(), value);
    }
    Ok(options)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(id: i64, version: Option<&str>) -> Config {
        Config {
            id,
            name: format!("c{id}"),
            last_used_with_version: version.map(str::to_owned),
            created_at: String::new(),
            modified_at: String::new(),
        }
    }

    fn ver(v: &str) -> Version {
        Version { version: v.into(), plugins: vec![] }
    }

    #[test]
    fn f1_missing_version_is_kept_when_falling_back() {
        let versions = [ver("1.0.200"), ver("1.0.100")];
        let choice = resolve_version(&cfg(1, Some("1.0.50")), &versions);
        assert_eq!(choice.version.unwrap().version, "1.0.200");
        assert_eq!(choice.missing.as_deref(), Some("1.0.50"));

        let choice = resolve_version(&cfg(1, Some("1.0.100")), &versions);
        assert_eq!(choice.version.unwrap().version, "1.0.100");
        assert_eq!(choice.missing, None);

        // A config never run has nothing to warn about
        assert_eq!(resolve_version(&cfg(1, None), &versions).missing, None);
        assert_eq!(resolve_version(&cfg(1, Some("")), &versions).missing, None);
    }

    #[test]
    fn f4_default_config_never_panics() {
        assert_eq!(default_config(&[], Some(3)), None);
        assert_eq!(default_config(&[cfg(1, None), cfg(2, None)], Some(2)), Some(2));
        assert_eq!(default_config(&[cfg(1, None), cfg(2, None)], Some(9)), Some(1));
        assert_eq!(after_delete(&[], Some(1), true), AfterDelete::CreateNew);
        assert_eq!(after_delete(&[], Some(1), false), AfterDelete::Nothing);
        assert_eq!(after_delete(&[cfg(4, None)], Some(1), true), AfterDelete::Select(4));
    }

    #[test]
    fn f10_temporary_copy_gets_own_id_and_name() {
        let first = new_temporary(&[], Some("1.0.0"));
        assert_eq!(first.id, -1);
        assert_eq!(first.name, "Temporary config");
        let copy = temporary_copy(&first, std::slice::from_ref(&first));
        assert_eq!(copy.id, -2);
        assert_eq!(copy.name, "Temporary config (copy)");
        assert_eq!(copy.last_used_with_version.as_deref(), Some("1.0.0"));
        let third = new_temporary(&[first, copy], None);
        assert_eq!((third.id, third.name.as_str()), (-3, "Temporary config 3"));
    }

    #[test]
    fn f9_gateway_off_clears_both_fields() {
        assert_eq!(gateway_update(false, "wss://gw", "secret"), UserUpdate::default());
        assert_eq!(gateway_update(true, "  ", "secret"), UserUpdate::default());
        let on = gateway_update(true, " wss://gw ", "");
        assert_eq!(on.custom_connection_gateway.as_deref(), Some("wss://gw"));
        assert_eq!(on.custom_connection_gateway_token, None);
    }

    #[test]
    fn f13_offers_only_roles_that_raise_the_limit() {
        let offer = |n: &str, m| RoleOffer {
            name: n.into(),
            max_connections: m,
            upgrade_text: String::new(),
            upgrade_url: None,
        };
        let offers = [offer("same", Some(3)), offer("more", Some(10)), offer("unlimited", None)];
        let names: Vec<_> = raising_offers(Some(3), &offers).into_iter().map(|o| o.name).collect();
        assert_eq!(names, ["more", "unlimited"]);
        assert!(raising_offers(None, &offers).is_empty());
        assert_eq!(limit_text(Some(1)), "1 connection");
        assert_eq!(limit_text(None), "unlimited connections");
    }

    #[test]
    fn profile_options_survive_the_form() {
        let options = serde_json::json!({"host": "h", "port": 2222, "jumpHost": "shared:3"});
        let options = options.as_object().unwrap();
        let form = split_profile_options("ssh", options);
        assert_eq!((form.host.as_str(), form.port.as_str(), form.user.as_str()), ("h", "2222", ""));
        assert!(form.more.contains("shared:3") && !form.more.contains("2222"));
        assert_eq!(&join_profile_options("ssh", &form).unwrap(), options);
        // Changing the type keeps only the fields it has
        let form = ProfileForm { user: "ops".into(), more: String::new(), ..form };
        assert!(!join_profile_options("telnet", &form).unwrap().contains_key("user"));
        for bad in [
            ProfileForm { port: "0".into(), ..Default::default() },
            ProfileForm { port: "ssh".into(), ..Default::default() },
            ProfileForm { more: "[]".into(), ..Default::default() },
        ] {
            assert!(join_profile_options("ssh", &bad).is_err(), "{bad:?}");
        }
    }
}
