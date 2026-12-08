//! What the relay is told by its environment. Only this binary reads it: the library takes the
//! [`RelayConfig`] built here.
//!
//! The database, the public origin and the state secret are required, and the relay does not
//! start without them. A provider is served only when every one of its variables is set; with
//! none set it is simply not configured, and with some set a warning names the missing ones
//! (never a value). Either way its routes answer "not configured" and the other providers work.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{Context as _, bail};
use jian_protocol::relay::ProviderId;
use jian_relay::{Provider, ProviderApp, Providers, RelayConfig, RelayError, Secret};
use jian_store::DatabaseUrl;
use serde_json::{Map, Value};

/// Where the relay listens when nothing says otherwise: loopback only, so an unconfigured run is
/// not reachable from the network. The image listens on every interface.
pub const DEFAULT_LISTEN: &str = "127.0.0.1:4420";

/// The pool size. The relay's queries are short; the link's notification listener holds a
/// connection of its own outside the pool.
const MAX_CONNECTIONS: u32 = 10;

/// The shortest state secret, in bytes: an HMAC-SHA256 key shorter than its 32-byte output is
/// weaker than the MAC.
const MIN_STATE_SECRET: usize = 32;

/// What the binary runs with.
#[derive(Debug)]
pub struct Settings {
    /// The address to listen on, as `host:port`.
    pub listen: String,
    /// What the relay library needs.
    pub relay: RelayConfig,
}

/// One variable of a provider's app, and where its value goes in [`ProviderApp`].
struct Var {
    name: &'static str,
    key: &'static str,
    secret: bool,
}

const fn config(name: &'static str, key: &'static str) -> Var {
    Var {
        name,
        key,
        secret: false,
    }
}

const fn secret(name: &'static str, key: &'static str) -> Var {
    Var {
        name,
        key,
        secret: true,
    }
}

/// A provider this relay knows: its id, its variables and how its adapter is built.
struct Known {
    id: &'static str,
    vars: &'static [Var],
    build: fn(&ProviderApp) -> Result<Arc<dyn Provider>, RelayError>,
}

const GITHUB_VARS: &[Var] = {
    use jian_plugin_github::relay::{
        APP_ID, CLIENT_ID, CLIENT_SECRET, PRIVATE_KEY, SLUG, WEBHOOK_SECRET,
    };
    &[
        config("GITHUB_APP_ID", APP_ID),
        config("GITHUB_APP_SLUG", SLUG),
        config("GITHUB_CLIENT_ID", CLIENT_ID),
        secret("GITHUB_CLIENT_SECRET", CLIENT_SECRET),
        secret("GITHUB_PRIVATE_KEY", PRIVATE_KEY),
        secret("GITHUB_WEBHOOK_SECRET", WEBHOOK_SECRET),
    ]
};

const LINEAR_VARS: &[Var] = {
    use jian_plugin_linear::relay::{CLIENT_ID, CLIENT_SECRET, WEBHOOK_SECRET};
    &[
        config("LINEAR_CLIENT_ID", CLIENT_ID),
        secret("LINEAR_CLIENT_SECRET", CLIENT_SECRET),
        secret("LINEAR_WEBHOOK_SECRET", WEBHOOK_SECRET),
    ]
};

const CLICKUP_VARS: &[Var] = {
    &[
        config("CLICKUP_CLIENT_ID", jian_plugin_clickup::relay::CLIENT_ID),
        secret(
            "CLICKUP_CLIENT_SECRET",
            jian_plugin_clickup::relay::CLIENT_SECRET,
        ),
    ]
};

const CANVA_VARS: &[Var] = {
    &[
        config("CANVA_CLIENT_ID", jian_plugin_canva::relay::CLIENT_ID),
        secret(
            "CANVA_CLIENT_SECRET",
            jian_plugin_canva::relay::CLIENT_SECRET,
        ),
    ]
};

const MICROSOFT_VARS: &[Var] = {
    &[
        config(
            "MICROSOFT_CLIENT_ID",
            jian_plugin_outlook_email::relay::CLIENT_ID,
        ),
        secret(
            "MICROSOFT_CLIENT_SECRET",
            jian_plugin_outlook_email::relay::CLIENT_SECRET,
        ),
    ]
};

const SLACK_VARS: &[Var] = {
    use jian_channel_slack::relay::{APP_ID, CLIENT_ID, CLIENT_SECRET, SIGNING_SECRET};
    &[
        config("SLACK_CLIENT_ID", CLIENT_ID),
        config("SLACK_APP_ID", APP_ID),
        secret("SLACK_CLIENT_SECRET", CLIENT_SECRET),
        secret("SLACK_SIGNING_SECRET", SIGNING_SECRET),
    ]
};

const KNOWN: &[Known] = &[
    Known {
        id: jian_plugin_github::GITHUB_ID,
        vars: GITHUB_VARS,
        build: |app| Ok(Arc::new(jian_plugin_github::relay::GithubRelay::new(app)?)),
    },
    Known {
        id: jian_plugin_linear::LINEAR_ID,
        vars: LINEAR_VARS,
        build: |_| Ok(Arc::new(jian_plugin_linear::relay::LinearRelay::new())),
    },
    Known {
        id: jian_plugin_clickup::CLICKUP_ID,
        vars: CLICKUP_VARS,
        build: |_| Ok(Arc::new(jian_plugin_clickup::relay::ClickUpRelay)),
    },
    Known {
        id: "canva",
        vars: CANVA_VARS,
        build: |_| Ok(Arc::new(jian_plugin_canva::relay::CanvaRelay)),
    },
    Known {
        id: "outlook_email",
        vars: MICROSOFT_VARS,
        build: |_| {
            Ok(Arc::new(
                jian_plugin_outlook_email::relay::OutlookEmailRelay,
            ))
        },
    },
    Known {
        id: jian_plugin_outlook_calendar::OUTLOOK_CALENDAR_ID,
        vars: MICROSOFT_VARS,
        build: |_| {
            Ok(Arc::new(
                jian_plugin_outlook_calendar::relay::OutlookCalendarRelay,
            ))
        },
    },
    Known {
        id: jian_channel_slack::KIND,
        vars: SLACK_VARS,
        build: |_| Ok(Arc::new(jian_channel_slack::relay::SlackRelay::new())),
    },
];

/// The settings `env` gives, where `env` answers a variable's value (the process environment in
/// `main`). A blank value counts as not set, as `VAR=` in a shell does.
pub fn from_env(env: impl Fn(&str) -> Option<String>) -> anyhow::Result<Settings> {
    let var = |name: &str| env(name).filter(|value| !value.trim().is_empty());
    let database_url =
        var("DATABASE_URL").context("DATABASE_URL is not set: the relay needs its Postgres")?;
    let public_origin = var("JIAN_PUBLIC_URL")
        .context("JIAN_PUBLIC_URL is not set: callback and webhook URLs are built on it")?;
    let public_origin = origin(&public_origin)?;
    let state_secret = var("JIAN_STATE_SECRET")
        .context("JIAN_STATE_SECRET is not set: it signs the state of every sign-in")?;
    if state_secret.len() < MIN_STATE_SECRET {
        bail!("JIAN_STATE_SECRET is shorter than {MIN_STATE_SECRET} bytes");
    }
    Ok(Settings {
        listen: var("JIAN_LISTEN").unwrap_or_else(|| DEFAULT_LISTEN.to_owned()),
        relay: RelayConfig {
            database_url: DatabaseUrl::new(database_url),
            max_connections: MAX_CONNECTIONS,
            public_origin,
            state_secret: Secret::new(state_secret),
            providers: providers(&var)?,
        },
    })
}

/// `text` as an origin, `scheme://host[:port]`: a path, query or fragment would end up inside
/// every callback URL, which must match the apps' registrations exactly.
fn origin(text: &str) -> anyhow::Result<String> {
    let url = reqwest::Url::parse(text)
        .context("JIAN_PUBLIC_URL is not a URL, such as https://relay.example")?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        bail!(
            "JIAN_PUBLIC_URL must be an http(s) origin with no path, such as https://relay.example"
        );
    }
    Ok(url.origin().ascii_serialization())
}

/// The registry: every provider whose variables are all set, built and checked now, so a bad
/// setting stops the relay at start and not at the first sign-in.
fn providers(var: &impl Fn(&str) -> Option<String>) -> anyhow::Result<Providers> {
    let mut providers = Providers::new();
    for known in KNOWN {
        let id = ProviderId::try_from(known.id).context("a built-in provider id is invalid")?;
        match app(known, var) {
            Some(app) => {
                let provider = (known.build)(&app)
                    .with_context(|| format!("the {} app is not usable", known.id))?;
                tracing::info!(provider = known.id, "provider configured");
                providers = providers.with(id, provider, app);
            }
            None => providers = providers.not_configured(id),
        }
    }
    Ok(providers)
}

/// The app of `known` from its variables, or `None` when any is missing.
fn app(known: &Known, var: &impl Fn(&str) -> Option<String>) -> Option<ProviderApp> {
    let mut config = Map::new();
    let mut secrets = BTreeMap::new();
    let mut missing = Vec::new();
    for item in known.vars {
        let Some(value) = var(item.name) else {
            missing.push(item.name);
            continue;
        };
        if item.secret {
            secrets.insert(item.key.to_owned(), Secret::new(unescape_newlines(value)));
        } else {
            config.insert(item.key.to_owned(), Value::String(value));
        }
    }
    if missing.len() == known.vars.len() {
        tracing::info!(
            provider = known.id,
            "provider not configured: none of its variables is set"
        );
        return None;
    }
    if !missing.is_empty() {
        // Names only: a value, even of a variable that is set, never reaches the log.
        tracing::warn!(
            provider = known.id,
            ?missing,
            "provider not configured: some of its variables are missing"
        );
        return None;
    }
    Some(ProviderApp {
        config: Value::Object(config),
        secrets,
    })
}

/// A PEM written on one line with `\n` escapes, as many secret stores and env files keep it, back
/// to its lines. Anything else, and a PEM with real line breaks, is left as it is.
fn unescape_newlines(value: String) -> String {
    if value.starts_with("-----BEGIN") && !value.contains('\n') {
        value.replace("\\n", "\n")
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env<'a>(vars: &'a [(&'a str, &'a str)]) -> impl Fn(&str) -> Option<String> + 'a {
        move |name| {
            vars.iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        }
    }

    const REQUIRED: [(&str, &str); 3] = [
        ("DATABASE_URL", "postgres://relay@db.example.test/relay"),
        ("JIAN_PUBLIC_URL", "https://relay.example/"),
        (
            "JIAN_STATE_SECRET",
            "synthetic-state-secret-0123456789abcdef",
        ),
    ];

    #[test]
    fn each_required_variable_is_named_when_missing() {
        for (missing, _) in REQUIRED {
            let vars: Vec<_> = REQUIRED
                .iter()
                .copied()
                .filter(|(name, _)| *name != missing)
                .collect();
            let error = from_env(env(&vars)).unwrap_err().to_string();
            assert!(error.contains(missing), "{error}");
        }
    }

    #[test]
    fn the_origin_is_normalised_and_a_path_is_refused() {
        let settings = from_env(env(&REQUIRED)).unwrap();
        assert_eq!(settings.relay.public_origin, "https://relay.example");
        assert_eq!(settings.listen, DEFAULT_LISTEN);
        let mut vars = REQUIRED.to_vec();
        vars[1].1 = "https://relay.example/v1";
        assert!(from_env(env(&vars)).is_err());
    }

    #[test]
    fn a_partly_configured_provider_is_left_out() {
        let mut vars = REQUIRED.to_vec();
        vars.extend([
            ("LINEAR_CLIENT_ID", "synthetic-client"),
            ("LINEAR_CLIENT_SECRET", "synthetic-secret"),
            ("LINEAR_WEBHOOK_SECRET", "synthetic-hook"),
            ("SLACK_CLIENT_ID", "synthetic-client"),
        ]);
        let providers = from_env(env(&vars)).unwrap().relay.providers;
        let linear = ProviderId::try_from("linear").unwrap();
        let slack = ProviderId::try_from("slack").unwrap();
        assert!(providers.get(&linear).is_some());
        assert!(providers.get(&slack).is_none());
    }

    #[test]
    fn an_escaped_pem_gets_its_lines_back() {
        assert_eq!(
            unescape_newlines("-----BEGIN KEY-----\\nabc\\n-----END KEY-----".to_owned()),
            "-----BEGIN KEY-----\nabc\n-----END KEY-----"
        );
        assert_eq!(unescape_newlines("se\\ncret".to_owned()), "se\\ncret");
    }
}
