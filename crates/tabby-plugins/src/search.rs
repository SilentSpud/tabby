//! npm registry search, as `PluginManagerService.listAvailable` did it.

use std::collections::HashMap;

use serde::Deserialize;

use crate::{LEGACY_PLUGIN_PREFIX, PLUGIN_PREFIX, PluginError, PluginInfo, PluginStore, is_blacklisted};

pub const OFFICIAL_NPM_ACCOUNT: &str = "eugenepankov";
pub const TRANSITION_KEYWORD: &str = "tabby-dummy-transition-plugin";
pub const PAGE_SIZE: usize = 250;

#[derive(Debug, Deserialize)]
pub struct SearchResponse {
    pub objects: Vec<SearchObject>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchObject {
    pub package: SearchPackage,
    #[serde(default)]
    pub search_score: Option<f64>,
    #[serde(default)]
    pub score: Option<Score>,
}

#[derive(Debug, Deserialize)]
pub struct Score {
    #[serde(rename = "final", default)]
    pub final_score: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct SearchPackage {
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub keywords: Option<Vec<String>>,
    #[serde(default)]
    pub links: Option<Links>,
    #[serde(default)]
    pub publisher: Option<User>,
    #[serde(default)]
    pub maintainers: Option<Vec<User>>,
}

#[derive(Debug, Deserialize)]
pub struct Links {
    #[serde(default)]
    pub homepage: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct User {
    #[serde(default)]
    pub username: Option<String>,
}

/// Turns one search response into plugin entries whose package names start with `prefix`.
pub fn plugins_from_response(response: SearchResponse, prefix: &str) -> Vec<PluginInfo> {
    response
        .objects
        .into_iter()
        .filter(|o| !o.package.keywords.as_ref().is_some_and(|k| k.iter().any(|k| k == TRANSITION_KEYWORD)))
        .filter(|o| o.package.name.starts_with(prefix) && !is_blacklisted(&o.package.name))
        .map(|o| {
            let p = o.package;
            PluginInfo {
                name: p.name[prefix.len()..].to_string(),
                is_legacy: prefix == LEGACY_PLUGIN_PREFIX,
                description: p.description.unwrap_or_default(),
                version: p.version,
                homepage: p.links.and_then(|l| l.homepage),
                author: p
                    .maintainers
                    .as_ref()
                    .and_then(|m| m.first())
                    .and_then(|u| u.username.clone())
                    .unwrap_or_default(),
                is_official: Some(
                    p.publisher.as_ref().and_then(|u| u.username.as_deref()) == Some(OFFICIAL_NPM_ACCOUNT),
                ),
                search_score: o.search_score.or_else(|| o.score.and_then(|s| s.final_score)),
                package_name: p.name,
                is_builtin: false,
                path: None,
                info: None,
            }
        })
        .collect()
}

/// Keeps the first entry per display name (tabby- results come before terminus- ones) and the
/// highest version among duplicates of the same package, then sorts by name.
pub fn merge(lists: Vec<Vec<PluginInfo>>) -> Vec<PluginInfo> {
    let mut by_name: HashMap<String, PluginInfo> = HashMap::new();
    let mut order = Vec::new();
    for plugin in lists.into_iter().flatten() {
        match by_name.get_mut(&plugin.name) {
            None => {
                order.push(plugin.name.clone());
                by_name.insert(plugin.name.clone(), plugin);
            }
            Some(existing) if existing.package_name == plugin.package_name => {
                let newer = match (semver::Version::parse(&plugin.version), semver::Version::parse(&existing.version)) {
                    (Ok(a), Ok(b)) => a > b,
                    _ => false,
                };
                if newer {
                    *existing = plugin;
                }
            }
            Some(_) => {}
        }
    }
    let mut out: Vec<PluginInfo> = order.into_iter().filter_map(|n| by_name.remove(&n)).collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

impl PluginStore {
    async fn search_keyword(&self, keyword: &str, prefix: &str, query: &str) -> Result<Vec<PluginInfo>, PluginError> {
        let text = format!("keywords:{keyword} {}", query.trim());
        let size = PAGE_SIZE.to_string();
        let response = self
            .client()
            .get(format!("{}/-/v1/search", self.registry()))
            .query(&[("text", text.trim()), ("size", size.as_str())])
            .send()
            .await?
            .error_for_status()?;
        let response: SearchResponse = response.json().await?;
        Ok(plugins_from_response(response, prefix))
    }

    /// Searches both keywords. Relevance ranking stays in the frontend
    /// (`tabby-plugin-manager/src/services/pluginSearchRanking.ts`).
    pub async fn search(&self, query: &str) -> Result<Vec<PluginInfo>, PluginError> {
        let (tabby, legacy) = tokio::join!(
            self.search_keyword("tabby-plugin", PLUGIN_PREFIX, query),
            self.search_keyword("terminus-plugin", LEGACY_PLUGIN_PREFIX, query),
        );
        // One failing source shouldn't hide the other.
        let legacy = legacy.unwrap_or_else(|e| {
            log::warn!("legacy plugin search failed: {e}");
            Vec::new()
        });
        Ok(merge(vec![tabby?, legacy]))
    }
}
