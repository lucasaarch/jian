//! The knobs of the server, which the binary that embeds it sets.

use std::time::Duration;

use crate::http::public_url::PublicUrl;
use crate::http::rate::Limit;
use crate::marketplaces::cloud::CloudConfig;

/// The knobs of the server. The binary sets them; the defaults are what production runs with.
#[derive(Debug, Clone)]
pub struct Settings {
    /// The gateway's release, told to peers in their welcome.
    pub gateway_version: Option<String>,
    /// How long a new socket may take to say hello.
    pub hello_timeout: Duration,
    /// How long a worker may say nothing before it is dropped. A worker pings much more often.
    pub idle_timeout: Duration,
    /// How often an open socket checks that its token is still valid, which is also how long a
    /// revocation made on another replica takes to cut it off.
    pub recheck_interval: Duration,
    /// How many authenticated requests and socket messages one tenant may make in all, whoever
    /// sends them. Per token limits stop one client; this one stops one tenant from taking the
    /// shared database and CPU from the others.
    pub tenant_requests: Limit,
    /// How many messages a client may send, per token.
    pub messages: Limit,
    /// How many public artifact links one network address may open, and how fast it earns them
    /// back: a link's token is a secret, so guessing one is slowed per address.
    pub public_per_address: Limit,
    /// Where the gateway is on the internet: what a link it hands out (a thread's page, a
    /// channel's pairing page) points at.
    pub public_url: Option<PublicUrl>,
    /// Whether a skill import may fetch from a private network: true unless the build is
    /// the Cloud, where the repository must be on a public address.
    pub skills_allow_internal: bool,
    /// Where a skill import makes its scratch repository; the system's temporary folder when none.
    pub skills_work_dir: Option<std::path::PathBuf>,
    /// Extra `name=value` settings for the `git` a skill import runs (a mirror, a CA bundle).
    pub skills_git_config: Vec<String>,
    /// Whether an agent's runs may use the gateway's own machine. A choice at start-up, on top
    /// of the self-hosted edition (see [`Settings::gateway_machine`]), which the Cloud
    /// never is: there it would be the operator's machine shared by
    /// every tenant.
    pub local_machine: bool,
    /// How many password tries one reader may make on one public link: every try counts, right
    /// or wrong. Kept in this process, so each replica gives its own allowance.
    pub public_unlock: Limit,
    /// The Jian Cloud this gateway reads plugin marketplaces through, and its relay key: without
    /// a key, the marketplace routes refuse and say why.
    pub cloud: CloudConfig,
}

impl Settings {
    /// Whether runs may use the gateway's own machine: the start-up choice, in the self-hosted
    /// build. The edition decides in the build, so no flag can turn it on in the Cloud. (`LocalExecutor` itself stays compiled: it is a library type other crates and tests
    /// use; only the gateway's use of it is gated.)
    #[must_use]
    pub fn gateway_machine(&self) -> bool {
        self.local_machine && cfg!(feature = "self-hosted")
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            gateway_version: None,
            hello_timeout: Duration::from_secs(10),
            idle_timeout: Duration::from_secs(90),
            recheck_interval: Duration::from_secs(30),
            tenant_requests: Limit {
                burst: 300,
                per_second: 100.0,
            },
            messages: Limit {
                burst: 60,
                per_second: 20.0,
            },
            public_per_address: Limit {
                burst: 30,
                per_second: 0.5,
            },
            public_url: None,
            skills_allow_internal: !cfg!(feature = "cloud"),
            skills_work_dir: None,
            skills_git_config: Vec::new(),
            local_machine: true,
            public_unlock: Limit {
                burst: 10,
                per_second: 10.0 / 60.0,
            },
            cloud: CloudConfig::default(),
        }
    }
}
