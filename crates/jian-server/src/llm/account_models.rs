//! The model a tenant's runs and summaries use, taken from its provider accounts.
//!
//! An agent that chose an account and a model answers with that model, through whichever account of
//! that vendor is the active one now. One that did not choose, or whose account is gone, whose
//! vendor has no active account, or whose model is no longer listed, answers with the first model
//! of the tenant's first active account. The provider comes back behind the shared circuit
//! breakers, so a vendor that is down is refused here for every tenant instead of being called
//! again by each run.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_core::{AccountMode, ModelInfo};
use jian_llm::{Effort, Tier};
use jian_store::secrets::Secret;
use jian_store::{AgentModel, Database, ProviderAccount, SubagentTier, TenantCtx};

use crate::http::guard::spawn_catching;
use crate::{LlmAccess, Model, ModelSource};

/// What a model with no stated window is assumed to read.
const DEFAULT_WINDOW: u32 = 128_000;
/// The most and the least a model is let write in one answer, in tokens.
const MAX_OUTPUT: u32 = 64_000;
const MIN_OUTPUT: u32 = 1_024;

/// How much a model is let write at once: what it says it writes, within a size that leaves the
/// window to the conversation.
fn output_room(says: Option<u32>, window: u32) -> u32 {
    says.unwrap_or(MAX_OUTPUT)
        .min(MAX_OUTPUT)
        .min(window / 4)
        .max(MIN_OUTPUT)
}

/// Which of an account's models is asked for.
#[derive(Clone, Copy)]
enum Wanted<'a> {
    /// The one an agent chose.
    Chosen(&'a AgentModel),
    /// The first it lists.
    First,
    /// Its cheapest, newest one.
    Light,
    /// One for a subagent's work, at most the one the agent chose (or the first, if it chose none).
    Tier(Option<&'a AgentModel>, SubagentTier),
}

impl<'a> Wanted<'a> {
    fn choice(self) -> Option<&'a AgentModel> {
        match self {
            Self::Chosen(choice) => Some(choice),
            Self::First | Self::Light | Self::Tier(_, SubagentTier::Light) => None,
            Self::Tier(choice, _) => choice,
        }
    }
}

/// The tier of the model catalog that a subagent's is.
fn tier_of(tier: SubagentTier) -> Tier {
    match tier {
        SubagentTier::Light => Tier::Light,
        SubagentTier::Standard => Tier::Standard,
        SubagentTier::Deep => Tier::Deep,
    }
}

/// The level an agent chose, where its model takes it; else a low one, which is enough to begin
/// with and is the owner's to raise. `None` for a model that takes no level.
fn effort_of(model: &ModelInfo, wanted: Option<&AgentModel>) -> Option<Effort> {
    let takes = |level: &str| model.reasoning_efforts.iter().any(|known| known == level);
    wanted
        .and_then(|w| w.effort.as_deref())
        .filter(|level| takes(level))
        .or_else(|| takes("low").then_some("low"))
        .and_then(Effort::parse)
}

/// The account an agent that chose `account` answers through: the active one of the same vendor.
pub(crate) fn in_use<'a>(
    accounts: &'a [ProviderAccount],
    account: &str,
) -> Option<&'a ProviderAccount> {
    let vendor = accounts.iter().find(|a| a.id == account)?.provider;
    accounts.iter().find(|a| a.active && a.provider == vendor)
}

/// A [`ModelSource`] over the provider accounts of the database.
pub struct AccountModels {
    db: Arc<Database>,
    llm: LlmAccess,
}

impl AccountModels {
    /// Models for the tenants of `db`, reached the way `llm` says. Pass the same [`LlmAccess`] the
    /// server's state holds, so the breakers and usage windows are shared.
    #[must_use]
    pub fn new(db: Arc<Database>, llm: LlmAccess) -> Self {
        Self { db, llm }
    }

    /// The model through the account an agent that chose `chosen` answers with: what `wanted` makes
    /// of the choice where it holds, and of none where it does not.
    async fn answering<'a>(
        &self,
        tenant: &TenantCtx,
        chosen: Option<&'a AgentModel>,
        wanted: impl Fn(Option<&'a AgentModel>) -> Wanted<'a>,
    ) -> Option<Model> {
        let accounts = self.db.provider_accounts(tenant).await.ok()?;
        if let Some(choice) = chosen
            && let Some(account) = in_use(&accounts, &choice.account)
            && let Some(model) = self.of_account(tenant, account, wanted(Some(choice))).await
        {
            return Some(model);
        }
        for account in accounts.iter().filter(|a| a.active) {
            if let Some(model) = self.of_account(tenant, account, wanted(None)).await {
                return Some(model);
            }
        }
        None
    }

    async fn of_account(
        &self,
        tenant: &TenantCtx,
        account: &ProviderAccount,
        wanted: Wanted<'_>,
    ) -> Option<Model> {
        let key: Option<Secret> =
            if jian_llm::capabilities(account.provider).signs_in_by_oauth(account.mode) {
                Some(
                    self.llm
                        .sign_in_access_token(&self.db, tenant, account.provider, &account.id)
                        .await
                        .ok()?,
                )
            } else {
                self.db.provider_key(tenant, &account.id).await.ok()?
            };
        let board = LlmAccess::board_key(tenant.id(), &account.id);
        let sink =
            (account.mode == AccountMode::Subscription).then(|| self.llm.limits.sink(&board));
        let provider = jian_llm::connect_account(
            account.provider,
            account.mode,
            key.as_ref().map_or("", Secret::expose),
            account.base_url.as_deref(),
            sink,
            &self.llm.http,
        )
        .ok()?;
        let provider: Arc<dyn jian_llm::Provider> = Arc::from(self.llm.breakers.guard(
            format!(
                "{:?}:{}",
                account.provider,
                account.base_url.as_deref().unwrap_or("")
            ),
            provider,
        ));
        let pick = |models: Vec<ModelInfo>| match wanted {
            Wanted::Chosen(choice) => models.into_iter().find(|m| m.id == choice.model),
            Wanted::First => models.into_iter().next(),
            Wanted::Light => models
                .into_iter()
                .find(|m| jian_llm::is_light_model(account.provider, &m.id)),
            Wanted::Tier(choice, tier) => {
                let own = match choice {
                    Some(choice) => models.iter().find(|m| m.id == choice.model)?,
                    None => models.first()?,
                };
                Some(jian_llm::tier_model(account.provider, own, &models, tier_of(tier)).clone())
            }
        };
        // A list that is old is gone by, and read again behind this run. One that has not got
        // what is wanted says nothing of the models that came since, so then it is read now.
        let held = self.llm.catalog.held(&board).map(|held| {
            if let Some(refresh) = held.refresh {
                let (kind, provider) = (account.provider, provider.clone());
                spawn_catching(tenant.id().clone(), "model list", async move {
                    refresh.run(kind, provider.as_ref()).await;
                });
            }
            (pick(held.models), held.old)
        });
        let first = match held {
            Some((Some(model), _)) => model,
            Some((None, false)) => return None,
            Some((None, true)) | None => {
                let listed = self
                    .llm
                    .catalog
                    .models(&board, account.provider, provider.as_ref())
                    .await;
                pick(listed.ok()?)?
            }
        };
        let window = first.context_window.unwrap_or(DEFAULT_WINDOW);
        let fast = !matches!(wanted, Wanted::Tier(..))
            && wanted.choice().is_some_and(|w| w.fast)
            && jian_llm::takes_fast(account.provider, &first.id);
        Some(Model {
            provider,
            kind: account.provider,
            context_window: window,
            max_output: output_room(first.max_output_tokens, window),
            effort: effort_of(&first, wanted.choice()),
            fast,
            price: first.price.filter(|_| !fast),
            tools: first.tools != Some(false),
            images: first.input_modalities.is_empty()
                || first.input_modalities.iter().any(|m| m == "image"),

            model: first.id,
        })
    }
}

impl ModelSource for AccountModels {
    fn model(&self, tenant: &TenantCtx) -> BoxFuture<'_, Option<Model>> {
        self.model_for(tenant, None)
    }

    fn model_for(
        &self,
        tenant: &TenantCtx,
        chosen: Option<AgentModel>,
    ) -> BoxFuture<'_, Option<Model>> {
        let tenant = tenant.clone();
        Box::pin(async move {
            self.answering(&tenant, chosen.as_ref(), |choice| {
                choice.map_or(Wanted::First, Wanted::Chosen)
            })
            .await
        })
    }

    fn tier_for(
        &self,
        tenant: &TenantCtx,
        chosen: Option<AgentModel>,
        tier: SubagentTier,
    ) -> BoxFuture<'_, Option<Model>> {
        let tenant = tenant.clone();
        Box::pin(async move {
            self.answering(&tenant, chosen.as_ref(), |choice| {
                Wanted::Tier(choice, tier)
            })
            .await
        })
    }

    fn light_for(
        &self,
        tenant: &TenantCtx,
        chosen: Option<AgentModel>,
    ) -> BoxFuture<'_, Option<Model>> {
        let tenant = tenant.clone();
        Box::pin(async move {
            let accounts = self.db.provider_accounts(&tenant).await.ok()?;
            let account = match &chosen {
                Some(choice) => in_use(&accounts, &choice.account)?,
                None => accounts.iter().find(|a| a.active)?,
            };
            self.of_account(&tenant, account, Wanted::Light).await
        })
    }
}
