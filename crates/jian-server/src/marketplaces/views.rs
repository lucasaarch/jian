//! What the marketplace routes answer, from the formats crate's types and the store's rows.

use jian_plugin_formats::{
    Bundle, Display, EntrySource, KeyScheme, MarketplaceSnapshot, OAuthClient, Server, ServerAuth,
};
use jian_protocol::marketplaces::{
    InstalledPluginView, InstalledServerView, KeySchemeView, MarketplaceEntryView, MarketplaceView,
    PluginBundleView, PluginDisplayView, PluginFieldView, PluginServerView, PluginSkillView,
    ServerAuthView, SkillFileView, UnsupportedView,
};
use jian_store::{PluginInstall, StoredMarketplace};

/// A marketplace's last snapshot, when it has one this gateway can read.
pub(super) fn snapshot(marketplace: &StoredMarketplace) -> Option<MarketplaceSnapshot> {
    serde_json::from_value(marketplace.snapshot.clone()?).ok()
}

/// A bundle kept in the store, when it still reads as one.
pub(super) fn stored_bundle(install: &PluginInstall) -> Option<Bundle> {
    serde_json::from_value(install.bundle.clone()).ok()
}

pub(super) fn marketplace(
    stored: &StoredMarketplace,
    installs: &[PluginInstall],
) -> MarketplaceView {
    let entries = snapshot(stored)
        .map(|snapshot| snapshot.marketplace.entries)
        .unwrap_or_default();
    let entries = entries
        .into_iter()
        .map(|entry| {
            let install = installs
                .iter()
                .find(|i| i.marketplace.as_ref() == Some(&stored.id) && i.name == entry.name);
            let unavailable_reason = match entry.source {
                EntrySource::Unavailable { reason } => Some(reason),
                EntrySource::Relative { .. } | EntrySource::Github { .. } => None,
            };
            MarketplaceEntryView {
                name: entry.name,
                description: entry.description,
                category: entry.category,
                icon: entry.icon,
                installable: unavailable_reason.is_none(),
                unavailable_reason,
                install_id: install.map(|i| i.id.to_string()),
                update_available: install.is_some_and(PluginInstall::update_available),
            }
        })
        .collect();
    MarketplaceView {
        id: stored.id.to_string(),
        repo: stored.repo.clone(),
        reference: stored.reference.clone(),
        name: stored.name.clone(),
        display_name: stored.display_name.clone(),
        commit: stored.last_commit.clone(),
        last_error: stored.last_error.clone(),
        fetched_at: stored.fetched_at.clone(),
        entries,
    }
}

pub(super) fn display(display: &Display) -> PluginDisplayView {
    PluginDisplayView {
        display_name: display.display_name.clone(),
        description: display.description.clone(),
        author: display.author.clone(),
        homepage: display.homepage.clone(),
        version: display.version.clone(),
        examples: (!display.examples.is_empty()).then(|| display.examples.clone()),
    }
}

fn scheme(scheme: KeyScheme) -> KeySchemeView {
    match scheme {
        KeyScheme::Bearer => KeySchemeView::Bearer,
        KeyScheme::Basic => KeySchemeView::Basic,
        KeyScheme::CustomHeader => KeySchemeView::CustomHeader,
    }
}

fn client_id(client: &OAuthClient) -> Option<String> {
    match client {
        OAuthClient::Dynamic => None,
        OAuthClient::Provided { client_id } => Some(client_id.clone()),
    }
}

fn server(server: &Server) -> PluginServerView {
    let auth = match &server.auth {
        ServerAuth::None => ServerAuthView::None,
        ServerAuth::ApiKey { scheme: s, header } => ServerAuthView::ApiKey {
            scheme: scheme(*s),
            header: header.clone(),
        },
        ServerAuth::OAuth { client } => ServerAuthView::Oauth {
            client_id: client_id(client),
        },
        ServerAuth::Mixed {
            scheme: s,
            header,
            client,
        } => ServerAuthView::Mixed {
            scheme: scheme(*s),
            header: header.clone(),
            client_id: client_id(client),
        },
    };
    PluginServerView {
        name: server.name.clone(),
        url: server.url.clone(),
        headers: server
            .headers
            .iter()
            .map(|h| (h.name.clone(), h.value.clone()))
            .collect(),
        auth,
        fields: server.fields.iter().map(field).collect(),
    }
}

pub(super) fn field(field: &jian_plugin_formats::Field) -> PluginFieldView {
    PluginFieldView {
        key: field.key.clone(),
        label: field.label.clone(),
        secret: field.secret,
        default: field.default.clone(),
    }
}

/// The kind's name on the wire: its serde name.
fn kind(kind: jian_plugin_formats::UnsupportedKind) -> String {
    serde_json::to_value(kind)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

pub(super) fn bundle(bundle: &Bundle) -> PluginBundleView {
    PluginBundleView {
        name: bundle.name.clone(),
        display: display(&bundle.display),
        skills: bundle
            .skills
            .iter()
            .map(|skill| PluginSkillView {
                name: skill.name.clone(),
                files: skill
                    .files
                    .iter()
                    .map(|(path, text)| SkillFileView {
                        path: path.clone(),
                        text: text.clone(),
                    })
                    .collect(),
                mentions: skill.mentions.clone(),
                without_counterpart: skill.without_counterpart.clone(),
            })
            .collect(),
        servers: bundle.servers.iter().map(server).collect(),
        unsupported: bundle
            .unsupported
            .iter()
            .map(|u| UnsupportedView {
                kind: kind(u.kind),
                name: u.name.clone(),
                reason: u.reason.clone(),
            })
            .collect(),
        hash: bundle.hash.clone(),
        installable: bundle.installable(),
    }
}

/// An install as the routes show it. `signed_in` says, per server account, whether an OAuth
/// server has a login yet.
pub(super) fn installed(
    install: &PluginInstall,
    needs_sign_in: &dyn Fn(&str) -> bool,
) -> InstalledPluginView {
    let bundle = stored_bundle(install);
    InstalledPluginView {
        id: install.id.to_string(),
        name: install.name.clone(),
        marketplace_id: install.marketplace.as_ref().map(ToString::to_string),
        marketplace_name: install.marketplace_name.clone(),
        marketplace_repo: install.marketplace_repo.clone(),
        marketplace_ref: install.marketplace_ref.clone(),
        source_repo: install.source_repo.clone(),
        source_commit: install.source_commit.clone(),
        bundle_hash: install.bundle_hash.clone(),
        display: bundle
            .as_ref()
            .map_or_else(|| display(&Display::default()), |b| display(&b.display)),
        skills: bundle
            .as_ref()
            .map(|b| b.skills.iter().map(|s| s.name.clone()).collect())
            .unwrap_or_default(),
        servers: install
            .servers
            .iter()
            .map(|s| InstalledServerView {
                server: s.server.clone(),
                account_id: s.account.to_string(),
                needs_sign_in: needs_sign_in(s.account.as_str()),
            })
            .collect(),
        update_available: install.update_available(),
        installed_at: install.installed_at.clone(),
        updated_at: install.updated_at.clone(),
    }
}
