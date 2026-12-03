//! The import of the old Node Jian at the first start.
//!
//! At a start, [`at_boot`] imports domains not yet `done` when `JIAN_IMPORT_FROM` is set or the old
//! desktop app left an `export.sql` in its folder. It never stops a start: whatever goes wrong is
//! logged and the gateway serves.
//!
//! The old keys come from `JIAN_IMPORT_*`; `jian-import` receives values, never environment access.

use std::path::{Path, PathBuf};

use anyhow::Context as _;
use jian_import::{ImportOptions, ImportReport, Importer, Scope, Source};
use jian_store::secrets::LocalKeyring;
use jian_store::{Database, TenantCtx};

/// The dump the old desktop app's export leaves next to its `database` folder.
const EXPORT_FILE: &str = "export.sql";
/// Where the old desktop app keeps its master key when the OS keychain does not seal it.
const OLD_KEY_FILE: &str = "local-gateway.json";

/// What the import needs besides a source.
#[derive(Clone, Default)]
pub struct ImportFlags {
    /// The old Jian's data to import at the first start: a `.sql` dump made from the desktop
    /// app's database, or the old gateway's `postgres://` URL. Read only, never changed.
    source: Option<String>,

    /// The old install's one master key (the desktop app's `JIAN_MASTER_KEY`), base64.
    master_key: Option<String>,

    /// The old install's master keys as JSON (the server's `JIAN_MASTER_KEYS`).
    master_keys: Option<String>,
}

fn given(value: Option<&String>) -> Option<&str> {
    value
        .map(|text| text.trim())
        .filter(|text| !text.is_empty())
}

impl ImportFlags {
    pub fn from_env() -> anyhow::Result<Self> {
        Ok(Self {
            source: crate::environment::optional_string("JIAN_IMPORT_FROM")?,
            master_key: crate::environment::optional_string("JIAN_IMPORT_MASTER_KEY")?,
            master_keys: crate::environment::optional_string("JIAN_IMPORT_MASTER_KEYS")?,
        })
    }
    /// The old keys: the list when given, else the single key under the id `local`. A key that
    /// does not parse is an error the person is told about.
    fn keys(&self, key_file: Option<&Path>) -> anyhow::Result<Option<LocalKeyring>> {
        if let Some(list) = given(self.master_keys.as_ref()) {
            let ring = LocalKeyring::for_reading_legacy(list)
                .context("JIAN_IMPORT_MASTER_KEYS is not usable")?;
            return Ok(Some(ring));
        }
        let single = given(self.master_key.as_ref())
            .map(str::to_owned)
            .or_else(|| key_file.and_then(unsealed_key));
        let Some(single) = single else {
            return Ok(None);
        };
        let list = serde_json::json!({ "local": single }).to_string();
        let ring = LocalKeyring::for_reading_legacy(&list)
            .context("the old master key (JIAN_IMPORT_MASTER_KEY) is not usable")?;
        Ok(Some(ring))
    }

    fn options(&self, scratch: PathBuf, key_file: Option<&Path>) -> anyhow::Result<ImportOptions> {
        Ok(ImportOptions {
            keys: self.keys(key_file)?,
            scratch_dir: scratch,
        })
    }
}

/// The key in the old desktop app's `local-gateway.json`, when it is stored in the clear
/// (`sealed` is false). A sealed one needs the OS keychain, which only the old app can open.
fn unsealed_key(path: &Path) -> Option<String> {
    let json: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if json.get("sealed")?.as_bool()? {
        return None;
    }
    Some(json.get("masterKey")?.as_str()?.to_owned())
}

/// The old desktop app's folder: `<application data>/Jian/gateway`.
fn old_desktop_dir() -> Option<PathBuf> {
    directories::BaseDirs::new().map(|dirs| dirs.config_dir().join("Jian").join("gateway"))
}

#[allow(clippy::print_stdout)]
fn print_report(report: &ImportReport) {
    println!("source: {}", report.source);
    for done in &report.domains {
        let result = &done.result;
        println!(
            "{}: {} (imported {}, already there {}, failed {}){}",
            done.domain.as_str(),
            result.status.as_str(),
            result.imported,
            result.already_there,
            result.failed,
            result
                .detail
                .as_deref()
                .map(|detail| format!(" - {detail}"))
                .unwrap_or_default()
        );
    }
    print_left(report);
}

#[allow(clippy::print_stdout)]
fn print_left(report: &ImportReport) {
    let left: Vec<_> = report
        .not_imported
        .iter()
        .filter(|table| table.rows > 0)
        .collect();
    if left.is_empty() {
        return;
    }
    println!("not imported yet (no table in the core for them):");
    for table in left {
        println!("  {}: {} rows", table.name, table.rows);
    }
}

/// The first-start import: with a source given, or an old desktop export found, takes the
/// domains not `done`. Never fails the start.
pub async fn at_boot(database: &Database, ctx: &TenantCtx, flags: &ImportFlags, data_dir: &Path) {
    let old_dir = old_desktop_dir();
    let from = if let Some(from) = given(flags.source.as_ref()) {
        from.to_owned()
    } else {
        let Some(path) = old_dir.as_deref().and_then(find_export) else {
            if old_dir
                .as_ref()
                .is_some_and(|dir| dir.join("database").join("PG_VERSION").is_file())
            {
                tracing::warn!(
                    "an old Jian database was found, but it is not a native Postgres; export \
                         it to {EXPORT_FILE} next to it (see the jian-import docs), or set \
                         `JIAN_IMPORT_FROM` to a dump.sql path"
                );
            }
            return;
        };
        path.to_string_lossy().into_owned()
    };
    let key_file = old_dir.map(|dir| dir.join(OLD_KEY_FILE));
    let attempt = async {
        let source = Source::parse(&from)?;
        let options = flags.options(data_dir.join("import-scratch"), key_file.as_deref())?;
        let report = Importer::new(database, ctx, &options)
            .run(&source, Scope::Pending)
            .await?;
        anyhow::Ok(report)
    };
    match attempt.await {
        Ok(report) => {
            if !report.domains.is_empty() {
                print_report(&report);
            }
        }
        Err(error) => {
            tracing::warn!(error = %format!("{error:#}"), "the import of the old Jian did not run; starting anyway");
        }
    }
}

fn find_export(dir: &Path) -> Option<PathBuf> {
    let path = dir.join(EXPORT_FILE);
    path.is_file().then_some(path)
}
