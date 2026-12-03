//! The gateway binary for a server.
//!
//! The environment maps into server settings. The `lifecycle` module owns the gateway's start,
//! drain and key setup.

// What a server prints at start-up is this binary's interface to whoever runs it.
#![allow(clippy::print_stdout)]

mod environment;
mod import_cli;
mod relay_flags;
mod shutdown;
mod slack_flags;

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::Context as _;
use jian_server::{PublicUrl, Settings};
use jian_server_bin::browser_flags;
use jian_server_bin::lifecycle;
use jian_server_bin::owner_token;
use jian_store::embedded::EmbeddedConfig;
use jian_store::secrets::LocalKeyring;
use jian_store::{Database, DatabaseSource, DatabaseUrl, DiskBlobs};

use crate::import_cli::ImportFlags;
use crate::shutdown::Shutdown;

/// Where the gateway listens when nothing says otherwise: loopback only, so an unconfigured
/// install is not reachable from the network.
const DEFAULT_ADDR: &str = "127.0.0.1:4410";

/// Settings read by the gateway process.
struct Config {
    /// `JIAN_ADDR`: the address to listen on, as `host:port`.
    addr: String,

    /// `JIAN_DATA_DIR`: where the embedded Postgres keeps its data. Ignored when a database URL is
    /// given. Defaults to the user's data directory for this operating system.
    data_dir: Option<PathBuf>,

    /// A Postgres to use instead of the embedded one, as a `postgres://` URL. It holds a
    /// password.
    database_url: Option<String>,

    /// Master keys as JSON, `{"<keyId>": "<base64 of 32 bytes>"}`, as the Node Jian takes them.
    /// With more than one key, `JIAN_ACTIVE_KEY_ID` says which wraps. Holds keys.
    master_keys: Option<String>,

    /// Which of the `JIAN_MASTER_KEYS` wraps new data keys.
    active_key_id: Option<String>,

    /// One master key, the base64 of 32 bytes, with the id `local`.
    /// Holds a key.
    master_key: Option<String>,

    /// The owner's token, at least 32 characters. Without one, the first start generates a token
    /// into `owner.token` in the data directory and later starts reuse it. Holds a secret.
    api_token: Option<String>,

    /// `JIAN_LOCAL_MACHINE`: whether agents may run their shell and file tools on this machine,
    /// when their workspace chose it, in a folder of their own under the data directory. On for a
    /// self-hosted install, where this machine is the owner's; a shared deployment turns it off,
    /// and its agents then use connected machines only. The Cloud build has no such setting: its
    /// gateway machine is shared by every tenant, so no setting can offer it.
    #[cfg(feature = "self-hosted")]
    local_machine: bool,

    /// `JIAN_PUBLIC_URL`: the external base address, such as `https://jian.example.com`, consumed
    /// by enabled capabilities that create links or accept callbacks. It does not enable them.
    public_url: Option<PublicUrl>,

    import: ImportFlags,

    slack: slack_flags::SlackFlags,

    relay: relay_flags::RelayFlags,

    browser: browser_flags::BrowserFlags,
}

impl Config {
    fn from_env() -> anyhow::Result<Self> {
        let public_url = environment::optional_string("JIAN_PUBLIC_URL")?
            .map(|value| {
                PublicUrl::parse(&value)
                    .map_err(|error| anyhow::anyhow!("JIAN_PUBLIC_URL: {error}"))
            })
            .transpose()?;
        #[cfg(feature = "self-hosted")]
        let local_machine = environment::optional_string("JIAN_LOCAL_MACHINE")?
            .map(|value| {
                value
                    .parse::<bool>()
                    .map_err(|error| anyhow::anyhow!("JIAN_LOCAL_MACHINE: {error}"))
            })
            .transpose()?
            .unwrap_or(true);

        Ok(Self {
            addr: environment::optional_string("JIAN_ADDR")?
                .unwrap_or_else(|| DEFAULT_ADDR.to_owned()),
            data_dir: environment::optional_path("JIAN_DATA_DIR"),
            database_url: environment::optional_string("DATABASE_URL")?,
            master_keys: environment::optional_string("JIAN_MASTER_KEYS")?,
            active_key_id: environment::optional_string("JIAN_ACTIVE_KEY_ID")?,
            master_key: environment::optional_string("JIAN_MASTER_KEY")?,
            api_token: environment::optional_string("JIAN_API_TOKEN")?,
            #[cfg(feature = "self-hosted")]
            local_machine,
            public_url,
            import: ImportFlags::from_env()?,
            slack: slack_flags::SlackFlags::from_env()?,
            relay: relay_flags::RelayFlags::from_env()?,
            browser: browser_flags::BrowserFlags::new(
                environment::optional_path("JIAN_OBSCURA_PATH"),
                environment::optional_path("JIAN_CHROMIUM_PATH"),
            ),
        })
    }

    /// The directory of the embedded database and of the master key file.
    fn data_dir(&self) -> anyhow::Result<PathBuf> {
        match &self.data_dir {
            Some(dir) => Ok(dir.clone()),
            None => default_data_dir(),
        }
    }

    /// The master keys: the server's list, else a single key, else the file in the
    /// data directory, made on the first start. An empty variable counts as not given. Only key
    /// ids are logged.
    fn master_keys(&self) -> anyhow::Result<LocalKeyring> {
        lifecycle::master_keys(
            &self.data_dir()?,
            self.master_keys.as_deref(),
            self.active_key_id.as_deref(),
            self.master_key.as_deref(),
        )
    }

    /// The database to open: the external one when a URL is given (an empty value counts as not
    /// given, as `DATABASE_URL=` in a shell does), otherwise the embedded one.
    fn database_source(&self) -> anyhow::Result<DatabaseSource> {
        if let Some(url) = self
            .database_url
            .as_deref()
            .filter(|url| !url.trim().is_empty())
        {
            return Ok(DatabaseSource::External(DatabaseUrl::new(url)));
        }
        let data_dir = self.data_dir()?;
        Ok(DatabaseSource::Embedded(EmbeddedConfig {
            data_dir,
            port: 0,
        }))
    }
}

/// `~/.local/share/jian` on Linux, `~/Library/Application Support/jian` on macOS,
/// `%APPDATA%\jian\data` on Windows.
fn default_data_dir() -> anyhow::Result<PathBuf> {
    lifecycle::default_data_dir()
}

fn main() -> anyhow::Result<()> {
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .max_blocking_threads(lifecycle::MAX_BLOCKING_THREADS)
        .build()
        .context("start the async runtime")?
        .block_on(run())
}

async fn run() -> anyhow::Result<()> {
    lifecycle::init_observability();
    let config = Config::from_env()?;
    let addr = config.addr.clone();
    let keys = config.master_keys()?;
    let settings = Settings {
        gateway_version: Some(env!("CARGO_PKG_VERSION").to_owned()),
        public_url: config.public_url.clone(),
        #[cfg(feature = "self-hosted")]
        local_machine: config.local_machine,
        #[cfg(not(feature = "self-hosted"))]
        local_machine: false,
        ..Settings::default()
    };
    let channels =
        jian_server_bin::channels::registry(config.slack.config(config.public_url.as_ref())?);
    let relay = config.relay.config()?;
    let source = config.database_source()?;
    let data_dir = config.data_dir()?;
    let (owner, owner_source) = owner_token::resolve(config.api_token.as_deref(), &data_dir)
        .context("cannot get the owner's token")?;
    match &source {
        DatabaseSource::External(_) => println!("database: external, from DATABASE_URL"),
        DatabaseSource::Embedded(config) => {
            println!(
                "database: embedded Postgres in {}",
                config.data_dir.display()
            );
        }
    }
    let mut shutdown = Shutdown::install().context("cannot listen for stop signals")?;

    let database = Arc::new(
        Database::open(source)
            .await
            .context("cannot open the database")?
            .with_master_keys(Arc::new(keys))
            // A server is reachable from outside, so its artifacts have links.
            .with_artifact_links(true)
            .with_blobs(Arc::new(DiskBlobs::new(data_dir.join("files")))),
    );
    // From here the database is up, so every way out goes through `close` below.
    let served = match lifecycle::prepare(&database, &owner).await {
        Ok(ctx) => {
            import_cli::at_boot(&database, &ctx, &config.import, &data_dir).await;
            lifecycle::serve(
                &addr,
                &database,
                &owner_source,
                lifecycle::Wiring {
                    settings,
                    channels,
                    relay,
                },
                &data_dir,
                &config.browser,
                shutdown.wait(),
            )
            .await
        }
        Err(error) => Err(error),
    };
    let closed = lifecycle::close(database).await;
    served?;
    closed
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use jian_server_bin::lifecycle::MASTER_KEY_FILE;
    use jian_store::secrets::MasterKeys as _;

    use super::*;

    fn config(data_dir: &Path) -> Config {
        Config {
            addr: DEFAULT_ADDR.to_owned(),
            data_dir: Some(data_dir.to_owned()),
            database_url: None,
            master_keys: None,
            active_key_id: None,
            master_key: None,
            api_token: None,
            #[cfg(feature = "self-hosted")]
            local_machine: true,
            public_url: None,
            import: ImportFlags::default(),
            slack: slack_flags::SlackFlags::default(),
            relay: relay_flags::RelayFlags::default(),
            browser: browser_flags::BrowserFlags::default(),
        }
    }

    #[test]
    fn without_a_database_url_the_embedded_server_is_used_in_the_given_directory() {
        let mut config = config(Path::new("/srv/jian"));
        let DatabaseSource::Embedded(embedded) = config.database_source().unwrap() else {
            panic!("expected the embedded database");
        };
        assert_eq!(embedded.data_dir, PathBuf::from("/srv/jian"));
        assert_eq!(embedded.port, 0);
        // A blank URL means none; a real one is external.
        config.database_url = Some("  ".to_owned());
        assert!(matches!(
            config.database_source().unwrap(),
            DatabaseSource::Embedded(_)
        ));
        config.database_url = Some("postgres://u:p@db.example.test/jian".to_owned());
        assert!(matches!(
            config.database_source().unwrap(),
            DatabaseSource::External(_)
        ));
    }

    /// A `Config` with key variables set as given, independent of the test process environment.
    fn with_keys(dir: &Path, list: Option<&str>, single: Option<&str>) -> Config {
        let mut config = config(dir);
        config.master_keys = list.map(str::to_owned);
        config.master_key = single.map(str::to_owned);
        config.active_key_id = None;
        config
    }

    // 32 bytes of 0x01, base64.
    const KEY: &str = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=";

    #[test]
    fn without_a_master_key_variable_a_key_file_is_made_once_and_reused() {
        let dir = tempfile::tempdir().unwrap();
        let first = with_keys(dir.path(), None, None).master_keys().unwrap();
        assert_eq!(first.active_key_id(), "local");
        assert!(dir.path().join(MASTER_KEY_FILE).is_file());
        let before = std::fs::read(dir.path().join(MASTER_KEY_FILE)).unwrap();
        with_keys(dir.path(), Some("  "), Some(""))
            .master_keys()
            .unwrap();
        assert_eq!(
            std::fs::read(dir.path().join(MASTER_KEY_FILE)).unwrap(),
            before
        );
    }

    #[test]
    fn a_master_key_variable_wins_over_the_file_and_a_bad_one_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let json = format!(r#"{{"prod":"{KEY}"}}"#);
        let keyring = with_keys(dir.path(), Some(&json), None)
            .master_keys()
            .unwrap();
        assert_eq!(keyring.key_ids(), ["prod"]);
        let keyring = with_keys(dir.path(), None, Some(KEY))
            .master_keys()
            .unwrap();
        assert_eq!(keyring.active_key_id(), "local");
        // Neither made a file: the variables are the source of truth.
        assert!(!dir.path().join(MASTER_KEY_FILE).exists());
        let error = with_keys(dir.path(), None, Some("short"))
            .master_keys()
            .unwrap_err();
        assert!(format!("{error:#}").contains("JIAN_MASTER_KEY is not usable"));
    }
}
