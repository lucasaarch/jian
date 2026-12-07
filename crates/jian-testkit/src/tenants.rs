//! Two tenants, each with data of every kind the core stores today: a machine, a phone, a
//! secret, a job, a session, a plugin marketplace and an installed plugin (a skill). A plugin with a
//! server account is installed by the tests that need one ([`Side::install_server_plugin`]), so
//! the tests that count a home's connector accounts find their own.

use std::collections::BTreeMap;

use jian_store::secrets::Secret;
use jian_store::{
    Database, Device, DeviceId, Job, Machine, MachineId, NewJob, NewPluginInstall, PluginInstall,
    PluginServerAccount, PluginSkill, StoredMarketplace, TenantCtx, TenantId,
};
use serde_json::json;

/// The owner under which every side stores its secret. The same text on both sides on purpose:
/// a read that mixed tenants up would come back with the other one's value, not with nothing.
pub const SECRET_OWNER: &str = "provider:isolation";

/// The kind of the job each side has queued. No handler is registered for it, so it stays queued
/// until a test claims it.
pub const JOB_KIND: &str = "isolation.probe";

/// The idempotency key both sides use for their job: one key, two tenants, two jobs.
pub const SHARED_KEY: &str = "same-key";

/// How long the session seeded here lasts.
const SESSION_TTL: std::time::Duration = std::time::Duration::from_secs(3600);

/// One tenant and everything the tests may aim at: its context, a token of each kind in clear
/// text (the fixture is the one place that has them) and what it owns.
pub struct Side {
    /// The tenant.
    pub id: TenantId,
    /// What the store asks for to touch its data.
    pub ctx: TenantCtx,
    /// Opens the tenant as its owner.
    pub owner_token: String,
    /// A machine of the tenant.
    pub machine: Machine,
    /// The token that machine's worker connects with.
    pub machine_token: String,
    /// A phone of the tenant.
    pub device: Device,
    /// The token that phone connects with.
    pub device_token: String,
    /// The text stored in the tenant's vault under [`SECRET_OWNER`].
    pub secret_text: String,
    /// The tenant's queued job.
    pub job: Job,
    /// A session of the tenant, clear text: the owner, signed in through the control plane.
    pub session: String,
    /// A marketplace the tenant added (besides the two every home starts with).
    pub marketplace: StoredMarketplace,
    /// A plugin installed from it, with one skill (`check`) and no server.
    pub install: PluginInstall,
}

/// A plugin to install, from the marketplace `marketplace` (its id and name), with one skill
/// `check` (a file beside it) and one server `api` whose secret is `secret`.
pub fn sample_plugin(
    name: &str,
    marketplace: Option<&StoredMarketplace>,
    secret: &str,
) -> NewPluginInstall {
    NewPluginInstall {
        name: name.to_owned(),
        marketplace: marketplace.map(|m| m.id.clone()),
        marketplace_name: marketplace
            .and_then(|m| m.name.clone())
            .unwrap_or_else(|| "acme".to_owned()),
        marketplace_repo: marketplace.map_or_else(|| "acme/plugins".to_owned(), |m| m.repo.clone()),
        marketplace_ref: None,
        marketplace_commit: "a".repeat(40),
        source_repo: "acme/plugins".to_owned(),
        source_commit: "b".repeat(40),
        bundle_hash: "c".repeat(64),
        bundle: json!({ "name": name }),
        machine_package: None,
        skills: vec![PluginSkill {
            name: "check".to_owned(),
            description: format!("Checks things for {name}"),
            instructions: "Look, then say what you saw.".to_owned(),
            files: BTreeMap::from([("reference.md".to_owned(), "More.".to_owned())]),
        }],
        servers: vec![PluginServerAccount {
            server: "api".to_owned(),
            account_name: format!("{name}:api"),
            config: json!({ "transport": "http", "url": "https://mcp.acme.test/mcp" }),
            secret: Some(Secret::new(secret.to_owned())),
            fields: Some(Secret::new(r#"{"TEAM":"core"}"#.to_owned())),
        }],
    }
}

impl Side {
    async fn seed(db: &Database, id: TenantId) -> Self {
        db.create_tenant(&id).await.unwrap();
        let ctx = db.tenant(id.clone()).await.unwrap();
        let owner_token = format!("owner-token-of-{id}-{}", "x".repeat(32));
        db.set_owner_token(&ctx, &owner_token).await.unwrap();
        let (machine, machine_token) = db.issue_machine(&ctx, "isolation box").await.unwrap();
        let (device, device_token) = db.issue_device(&ctx, "isolation phone").await.unwrap();
        let secret_text = format!("sk-test-of-{id}");
        db.vault()
            .put(&ctx, SECRET_OWNER, &Secret::new(secret_text.clone()))
            .await
            .unwrap();
        let job = db
            .enqueue_job(
                &ctx,
                NewJob::new(JOB_KIND, json!({ "of": id.as_str() })).idempotent(SHARED_KEY),
            )
            .await
            .unwrap()
            .job;
        let session = db
            .start_session(&ctx, SESSION_TTL)
            .await
            .unwrap()
            .token
            .expose()
            .to_owned();
        let marketplace = db
            .add_plugin_marketplace(&ctx, "acme/plugins", None)
            .await
            .unwrap();
        let mut tools = sample_plugin("acme-tools", Some(&marketplace), "");
        tools.servers.clear();
        let install = db.install_plugin(&ctx, &tools).await.unwrap();
        Self {
            id,
            ctx,
            owner_token,
            machine,
            machine_token: machine_token.expose().to_owned(),
            device,
            device_token: device_token.expose().to_owned(),
            secret_text,
            job,
            session,
            marketplace,
            install,
        }
    }

    /// Installs `acme-api` from [`Side::marketplace`]: the sample plugin, whose server `api` is a
    /// shared `mcp` account with the secret returned.
    pub async fn install_server_plugin(&self, db: &Database) -> (PluginInstall, String) {
        let secret = format!("plugin-secret-of-{}", self.id);
        let new = sample_plugin("acme-api", Some(&self.marketplace), &secret);
        (db.install_plugin(&self.ctx, &new).await.unwrap(), secret)
    }

    /// The machine's id in the form the store takes.
    pub fn machine_id(&self) -> MachineId {
        MachineId::new(self.machine.id.clone())
    }

    /// The device's id in the form the store takes.
    pub fn device_id(&self) -> DeviceId {
        DeviceId::new(self.device.id.clone())
    }

    /// The name of the tenant's schema, which is also its role.
    pub fn schema(&self) -> String {
        self.id.schema_name()
    }
}

/// Tenants A and B, made in one database with the same kinds of data and different values.
pub struct TwoTenants {
    /// The first tenant.
    pub a: Side,
    /// The second tenant.
    pub b: Side,
}

impl TwoTenants {
    /// Makes both tenants in `db`, which must be migrated and have master keys (see
    /// [`crate::master_keys`]). Their ids are random, because a tenant's role belongs to the whole
    /// server and tests in other databases of it, or other processes, make tenants too (see
    /// [`crate::cluster`]).
    pub async fn seed(db: &Database) -> Self {
        let token = crate::unique();
        let id = |side: &str| TenantId::parse(&format!("iso{side}{token}")).unwrap();
        Self {
            a: Side::seed(db, id("a")).await,
            b: Side::seed(db, id("b")).await,
        }
    }

    /// `(actor, victim)` both ways round: the same operation is run by A on B's data and by B on
    /// A's, so a one-sided mistake (a hard-coded tenant, a lucky ordering) shows up.
    pub fn crossings(&self) -> [(&Side, &Side); 2] {
        [(&self.a, &self.b), (&self.b, &self.a)]
    }
}
