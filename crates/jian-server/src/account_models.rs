//! The model a tenant's runs and summaries use, taken from its provider accounts.
//!
//! An agent that chose an account and a model answers with that model, through whichever account
//! of that vendor is the active one now. One that did not choose, or whose account is gone, whose
//! vendor has no active account, or whose model is no longer listed, answers with the first model of the
//! workspace's first active account. The provider comes back behind the shared circuit breakers, so a vendor
//! that is down is refused here for every workspace instead of being called again by each run.

use std::sync::Arc;

use futures_util::future::BoxFuture;
use jian_core::{AccountMode, ModelInfo, ProviderKind};
use jian_llm::Effort;
use jian_store::secrets::Secret;
use jian_store::{AgentModel, Database, ProviderAccount, SubagentTier, TenantCtx};

use crate::guard::spawn_catching;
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

/// Whether a vendor sells this model as its small one. A vendor not named here sells none by name.
fn is_light(provider: ProviderKind, model: &str) -> bool {
    let names: &[&str] = match provider {
        ProviderKind::Anthropic => &["haiku"],
        ProviderKind::OpenAi => &["luna", "mini", "nano"],
        ProviderKind::Google => &["flash-lite", "flash"],
        ProviderKind::Xai => &["mini", "fast"],
        _ => &[],
    };
    names.iter().any(|name| model.contains(name))
}

/// How much model the name of one says it is, for the vendors whose names say it: whole words, so
/// `gemini` is no `mini`. A family named for neither end is the middle one.
fn named_tier(model: &ModelInfo) -> SubagentTier {
    const LIGHT: [&str; 7] = ["haiku", "luna", "mini", "nano", "lite", "flash", "fast"];
    const DEEP: [&str; 7] = ["opus", "fable", "mythos", "pro", "astra", "heavy", "max"];
    let has = |names: &[&str]| {
        model
            .id
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|word| names.contains(&word))
    };
    if has(&LIGHT) {
        SubagentTier::Light
    } else if has(&DEEP) {
        SubagentTier::Deep
    } else {
        SubagentTier::Standard
    }
}

/// The version in a model's name (`claude-haiku-4-5-20251001` is 4.5), a later one being greater. A
/// date is no version.
fn version(model: &str) -> Vec<u32> {
    model
        .split(|c: char| !c.is_ascii_digit())
        .filter_map(|digits| digits.parse().ok())
        .filter(|number| *number < 1_000)
        .take(2)
        .collect()
}

/// Whether a model answers a conversation in words. A vendor's list has models that draw, speak and
/// search beside those that do, and says so in their names where it says it nowhere else.
fn converses(model: &ModelInfo) -> bool {
    const OTHERS: [&str; 12] = [
        "embed",
        "tts",
        "audio",
        "image",
        "realtime",
        "transcribe",
        "whisper",
        "moderation",
        "search",
        "instruct",
        "live",
        "robotics",
    ];
    let speaks = &model.output_modalities;
    (speaks.is_empty() || speaks.iter().any(|kind| kind == "text"))
        && !OTHERS.iter().any(|other| model.id.contains(other))
        && model
            .lifecycle
            .as_deref()
            .is_none_or(|stage| stage != "deprecated" && stage != "retired")
}

/// The model of `listed` for a subagent's work of this tier, for an agent that answers with `own`:
/// the newest of that tier where it is below `own`, else `own` itself. Never one above it: what an
/// agent costs is its owner's choice, and work it hands on costs no more than its own.
fn tier_model<'a>(
    provider: ProviderKind,
    own: &'a ModelInfo,
    listed: &'a [ModelInfo],
    tier: SubagentTier,
) -> &'a ModelInfo {
    let by_name = matches!(
        provider,
        ProviderKind::Anthropic
            | ProviderKind::OpenAi
            | ProviderKind::Google
            | ProviderKind::Xai
            | ProviderKind::OpenRouter
    );
    if !by_name || tier >= named_tier(own) {
        return own;
    }
    // Where both prices are known the names do not have the last word.
    let dearer = |model: &ModelInfo| {
        own.price
            .zip(model.price)
            .is_some_and(|(own, other)| other.rates.output > own.rates.output)
    };
    // A router lists every vendor's: the names are compared within one.
    let vendor = |id: &str| id.rsplit_once('/').map(|(vendor, _)| vendor.to_owned());
    listed
        .iter()
        // Of two of one version the first is taken: a vendor lists its newest first.
        .rev()
        .filter(|model| {
            named_tier(model) == tier
                && converses(model)
                && !dearer(model)
                && vendor(&model.id) == vendor(&own.id)
        })
        .max_by_key(|model| version(&model.id))
        .unwrap_or(own)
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
        let key: Option<Secret> = if account.mode == AccountMode::Subscription
            && account.provider == ProviderKind::OpenAi
        {
            Some(
                self.llm
                    .codex_access_token(&self.db, tenant, &account.id)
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
                .find(|m| is_light(account.provider, &m.id)),
            Wanted::Tier(choice, tier) => {
                let own = match choice {
                    Some(choice) => models.iter().find(|m| m.id == choice.model)?,
                    None => models.first()?,
                };
                Some(tier_model(account.provider, own, &models, tier).clone())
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
            compact_at: wanted
                .choice()
                .and_then(|choice| choice.compact_at)
                .and_then(|at| u64::try_from(at).ok()),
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

#[cfg(test)]
mod tests {
    use jian_core::ModelPrice;

    use super::*;

    fn list(ids: &[&str]) -> Vec<ModelInfo> {
        let model = |id: &&str| ModelInfo {
            id: (*id).to_owned(),
            ..ModelInfo::default()
        };
        ids.iter().map(model).collect()
    }

    fn picks(provider: ProviderKind, ids: &[&str], own: &str) -> [String; 3] {
        let listed = list(ids);
        let own = listed.iter().find(|model| model.id == own).unwrap();
        SubagentTier::ALL.map(|tier| tier_model(provider, own, &listed, tier).id.clone())
    }

    const CLAUDE: [&str; 7] = [
        "claude-fable-5-2",
        "claude-opus-5-5",
        "claude-sonnet-5-5",
        "claude-haiku-5-5",
        "claude-haiku-4-5-20251001",
        "claude-sonnet-4-5",
        "claude-opus-4-1",
    ];

    #[test]
    fn a_tier_is_the_newest_of_its_names_and_never_above_the_agents_own_model() {
        let of = |own| picks(ProviderKind::Anthropic, &CLAUDE, own);
        for own in ["claude-fable-5-2", "claude-opus-4-1"] {
            assert_eq!(of(own), ["claude-haiku-5-5", "claude-sonnet-5-5", own]);
        }
        for own in ["claude-sonnet-5-5", "claude-sonnet-4-5"] {
            assert_eq!(of(own), ["claude-haiku-5-5", own, own]);
        }
        let own = "claude-haiku-4-5-20251001";
        assert_eq!(of(own), [own, own, own]);
    }

    #[test]
    fn what_does_not_hold_a_conversation_is_no_tier_and_an_unsorted_list_is_read_by_version() {
        let ids = [
            "gpt-4o-mini-tts",
            "gpt-5-mini",
            "gpt-6-astra",
            "gpt-6-luna",
            "gpt-6",
            "gpt-image-7-mini",
            "gpt-5.5",
        ];
        let got = picks(ProviderKind::OpenAi, &ids, "gpt-6-astra");
        assert_eq!(got, ["gpt-6-luna", "gpt-6", "gpt-6-astra"]);
        let ids = ["gemini-3-pro", "gemini-3-flash", "gemini-4-flash-live"];
        let got = picks(ProviderKind::Google, &ids, "gemini-3-pro");
        assert_eq!(got, ["gemini-3-flash", "gemini-3-pro", "gemini-3-pro"]);
    }

    #[test]
    fn a_routers_other_vendors_and_a_server_of_the_owners_own_are_not_picked_from() {
        let ids = [
            "openai/gpt-6-luna",
            "anthropic/claude-opus-5-5",
            "anthropic/claude-haiku-5-5",
        ];
        let got = picks(ProviderKind::OpenRouter, &ids, "anthropic/claude-opus-5-5");
        assert_eq!(got[0], "anthropic/claude-haiku-5-5");
        assert_eq!(got[1], "anthropic/claude-opus-5-5");
        let ids = ["qwen-max", "qwen-mini"];
        assert_eq!(
            picks(ProviderKind::Ollama, &ids, "qwen-max"),
            ["qwen-max"; 3]
        );
    }

    #[test]
    fn a_model_that_costs_more_than_the_agents_own_is_not_picked_whatever_it_is_called() {
        let price = |output| {
            ModelPrice::read(|path| match path {
                "input" => Some(1.0),
                "output" => Some(output),
                _ => None,
            })
        };
        let mut listed = list(&["claude-opus-5-5", "claude-sonnet-6", "claude-sonnet-5-5"]);
        listed[0].price = price(20.0);
        listed[1].price = price(30.0);
        listed[2].price = price(10.0);
        let pick = tier_model(
            ProviderKind::Anthropic,
            &listed[0],
            &listed,
            SubagentTier::Standard,
        );
        assert_eq!(pick.id, "claude-sonnet-5-5");
    }

    #[test]
    fn a_model_the_vendor_is_taking_away_is_not_picked() {
        let mut listed = list(&["claude-opus-5-5", "claude-haiku-5-5"]);
        listed[1].lifecycle = Some("deprecated".to_owned());
        let pick = tier_model(
            ProviderKind::Anthropic,
            &listed[0],
            &listed,
            SubagentTier::Light,
        );
        assert_eq!(pick.id, "claude-opus-5-5");
    }
}
