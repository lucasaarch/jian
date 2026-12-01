//! The flags that say which browser programs the gateway may use for the agent's pages.
//!
//! Obscura is the default and Chromium the fallback for a site Obscura cannot run. A path given
//! here wins; without one the program is looked for on `PATH`, and a Chromium where its installer
//! puts it, as on no desktop but Linux's is it on `PATH`. Chrome, Edge and Brave are all that engine.
//! The desktop app brings its own: the system's web view in Obscura's place
//! ([`BrowserFlags::with_own`]), or, where the system has none to use, an Obscura beside the app
//! ([`BrowserFlags::carried`]). A gateway with none of them has no browser: the runs get no
//! `browser_*` tool and PDF and PNG downloads answer 501.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use clap::Args;
use jian_browser::{
    Browser, CdpBrowser, Engine, EngineConfig, NetworkPolicy, Sessions, WithFallback, discover,
};

/// How long a run's page stays open unused: past it the page is closed, and with it the program
/// can stop.
const PAGE_IDLE: Duration = Duration::from_mins(10);

/// Where the browser programs are.
#[derive(Args, Default)]
pub struct BrowserFlags {
    /// The Obscura program (the default browser). Without it, `obscura` on `PATH`.
    #[arg(long, env = "JIAN_OBSCURA_PATH", value_name = "PATH")]
    obscura_path: Option<PathBuf>,

    /// The Chromium or Chrome program (the fallback). Without it, `chromium` or `google-chrome`
    /// on `PATH`.
    #[arg(long, env = "JIAN_CHROMIUM_PATH", value_name = "PATH")]
    chromium_path: Option<PathBuf>,

    /// The host's own browser, which takes Obscura's place.
    #[arg(skip)]
    own: Option<Arc<dyn Browser>>,
}

/// The browser of this gateway, and the programs behind it.
pub struct Browsers {
    /// What pages and artifacts are opened with.
    pub browser: Arc<dyn Browser>,
    programs: Vec<CdpBrowser>,
}

impl Browsers {
    /// The pages the runs hold.
    pub fn sessions(&self) -> Arc<Sessions> {
        Arc::new(Sessions::new(Arc::clone(&self.browser), PAGE_IDLE))
    }

    /// Stops the programs now: the gateway is going down.
    pub async fn shutdown(&self) {
        for program in &self.programs {
            program.shutdown().await;
        }
    }
}

const CHROMIUM_NAMES: &[&str] = &[
    "chromium",
    "chromium-browser",
    "google-chrome",
    "google-chrome-stable",
    "chrome",
    "microsoft-edge",
    "brave-browser",
];

/// Where the installers of macOS and Windows put a Chromium, as in `/Applications` and
/// `C:\\Program Files`. Linux's put it on `PATH`.
const INSTALLED: &[(&str, &str)] = if cfg!(target_os = "macos") {
    &[
        ("Google Chrome.app/Contents/MacOS", "Google Chrome"),
        ("Chromium.app/Contents/MacOS", "Chromium"),
        ("Microsoft Edge.app/Contents/MacOS", "Microsoft Edge"),
        ("Brave Browser.app/Contents/MacOS", "Brave Browser"),
    ]
} else if cfg!(windows) {
    &[
        ("Google\\Chrome\\Application", "chrome"),
        ("Chromium\\Application", "chrome"),
        ("Microsoft\\Edge\\Application", "msedge"),
        ("BraveSoftware\\Brave-Browser\\Application", "brave"),
    ]
} else {
    &[]
};

/// The folders programs are installed under on this system.
fn places() -> Vec<PathBuf> {
    let from = |name: &str| std::env::var_os(name).map(PathBuf::from);
    if cfg!(target_os = "macos") {
        let home = from("HOME").map(|home| home.join("Applications"));
        std::iter::once(PathBuf::from("/Applications"))
            .chain(home)
            .collect()
    } else {
        ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
            .into_iter()
            .filter_map(from)
            .collect()
    }
}

/// The first Chromium that is installed under one of `places`, in the order they are preferred.
fn installed(places: &[PathBuf]) -> Option<PathBuf> {
    INSTALLED.iter().find_map(|(folder, name)| {
        places
            .iter()
            .find_map(|place| discover(&[name], place.join(folder).as_os_str()))
    })
}

impl BrowserFlags {
    /// The flags of an app that carries an Obscura in `folder`, when it does.
    #[must_use]
    pub fn carried(folder: &Path) -> Self {
        Self {
            obscura_path: discover(&["obscura"], folder.as_os_str()),
            ..Self::default()
        }
    }

    /// The flags of an app that opens pages with `own`.
    #[must_use]
    pub fn with_own(own: Arc<dyn Browser>) -> Self {
        Self {
            own: Some(own),
            ..Self::default()
        }
    }

    /// The browser, or `None` when no program is there. `path` is where a program is looked for
    /// when no flag names it.
    pub fn find(&self, path: &OsStr, policy: NetworkPolicy) -> Option<Browsers> {
        self.find_in(path, &places(), policy)
    }

    fn find_in(&self, path: &OsStr, places: &[PathBuf], policy: NetworkPolicy) -> Option<Browsers> {
        let make = |engine: Engine, flag: &Option<PathBuf>, names: &[&str]| {
            let binary = match flag {
                Some(binary) if binary.is_file() => Some(binary.clone()),
                Some(binary) => {
                    tracing::warn!(path = %binary.display(), "the browser program named is not a file");
                    None
                }
                None => discover(names, path).or_else(|| match engine {
                    Engine::Chromium => installed(places),
                    Engine::Obscura => None,
                }),
            }?;
            tracing::info!(engine = engine.name(), path = %binary.display(), "browser found");
            Some(CdpBrowser::new(EngineConfig::new(engine, binary, policy)))
        };
        let obscura = match self.own {
            Some(_) => None,
            None => make(Engine::Obscura, &self.obscura_path, &["obscura"]),
        };
        let chromium = make(Engine::Chromium, &self.chromium_path, CHROMIUM_NAMES);
        let programs: Vec<CdpBrowser> = obscura.iter().chain(&chromium).cloned().collect();
        let shared = |program: CdpBrowser| Arc::new(program) as Arc<dyn Browser>;
        let mut engines = self
            .own
            .clone()
            .into_iter()
            .chain(programs.iter().cloned().map(shared));
        let primary = engines.next()?;
        Some(Browsers {
            browser: Arc::new(WithFallback::new(primary, engines.next())),
            programs,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;
    use futures_util::future::BoxFuture;

    #[derive(Parser)]
    struct Cli {
        #[command(flatten)]
        browser: BrowserFlags,
    }

    #[test]
    fn with_no_program_there_is_no_browser() {
        let cli = Cli::parse_from(["jian"]);
        let empty = tempfile::tempdir().unwrap();
        assert!(
            cli.browser
                .find_in(empty.path().as_os_str(), &[], NetworkPolicy::AnyNetwork)
                .is_none()
        );
    }

    #[test]
    fn a_path_that_is_not_a_file_is_no_browser() {
        let cli = Cli::parse_from(["jian", "--obscura-path", "/nowhere/obscura"]);
        let empty = tempfile::tempdir().unwrap();
        assert!(
            cli.browser
                .find_in(empty.path().as_os_str(), &[], NetworkPolicy::AnyNetwork)
                .is_none()
        );
    }

    #[test]
    fn a_program_on_the_path_is_found_and_the_flag_wins() {
        let dir = tempfile::tempdir().unwrap();
        let named = dir.path().join("obscura");
        std::fs::write(&named, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&named, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let cli = Cli::parse_from(["jian"]);
        let found = cli
            .browser
            .find_in(dir.path().as_os_str(), &[], NetworkPolicy::AnyNetwork)
            .unwrap();
        assert_eq!(found.browser.engine(), "obscura");
        let cli = Cli::parse_from(["jian", "--chromium-path", named.to_str().unwrap()]);
        let found = cli
            .browser
            .find_in(OsStr::new(""), &[], NetworkPolicy::AnyNetwork)
            .unwrap();
        assert_eq!(found.browser.engine(), "chromium");
    }

    fn program(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    /// As a person has them: in a folder of programs, and on no `PATH`.
    #[cfg(any(target_os = "macos", windows))]
    #[test]
    fn an_installed_browser_is_found_where_its_installer_put_it() {
        let dir = tempfile::tempdir().unwrap();
        let (none, places) = (tempfile::tempdir().unwrap(), [dir.path().to_owned()]);
        let find = || {
            BrowserFlags::default().find_in(
                none.path().as_os_str(),
                &places,
                NetworkPolicy::AnyNetwork,
            )
        };
        assert!(find().is_none());
        for (folder, name) in INSTALLED {
            let name = if cfg!(windows) {
                format!("{name}.exe")
            } else {
                (*name).to_owned()
            };
            let path = dir.path().join(folder).join(name);
            program(&path);
            assert_eq!(installed(&places), Some(path.clone()));
            assert_eq!(find().unwrap().browser.engine(), "chromium");
            std::fs::remove_file(path).unwrap();
        }
    }

    struct Own;

    impl Browser for Own {
        fn engine(&self) -> &'static str {
            "own"
        }

        fn open(
            &self,
        ) -> BoxFuture<'_, Result<Box<dyn jian_browser::Session>, jian_browser::BrowserError>>
        {
            Box::pin(async { Err(jian_browser::BrowserError::Closed) })
        }
    }

    #[test]
    fn the_hosts_own_browser_takes_the_place_of_obscura_alone() {
        let dir = tempfile::tempdir().unwrap();
        let find = || {
            BrowserFlags::with_own(Arc::new(Own))
                .find_in(dir.path().as_os_str(), &[], NetworkPolicy::AnyNetwork)
                .unwrap()
        };
        let exe = |name: &str| {
            dir.path().join(if cfg!(windows) {
                format!("{name}.exe")
            } else {
                name.to_owned()
            })
        };
        program(&exe("obscura"));
        let found = find();
        assert_eq!(found.browser.engine(), "own");
        assert!(found.programs.is_empty());
        program(&exe("chrome"));
        let found = find();
        assert_eq!(found.browser.engine(), "own");
        assert_eq!(found.programs.len(), 1);
    }

    #[test]
    fn the_browser_an_app_carries_comes_before_one_that_is_installed() {
        let dir = tempfile::tempdir().unwrap();
        let carries = |dir: &Path| BrowserFlags::carried(dir).obscura_path;
        assert_eq!(carries(dir.path()), None);
        let name = if cfg!(windows) {
            "obscura.exe"
        } else {
            "obscura"
        };
        program(&dir.path().join(name));
        assert_eq!(carries(dir.path()), Some(dir.path().join(name)));
        program(&dir.path().join(if cfg!(windows) {
            "chrome.exe"
        } else {
            "chrome"
        }));
        let found = BrowserFlags::carried(dir.path())
            .find_in(dir.path().as_os_str(), &[], NetworkPolicy::AnyNetwork)
            .unwrap();
        assert_eq!(found.browser.engine(), "obscura");
        assert_eq!(found.programs.len(), 2);
    }
}
