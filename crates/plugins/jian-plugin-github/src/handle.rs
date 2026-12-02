//! What a delivery does once the relay has verified it: [`handle`] tells the agents what happened
//! (with the item it is about, so the host can send it to the thread started from that item) and,
//! when the installation names an agent to review and the delivery is a pull request that wants
//! one, asks it, once per head commit.
//!
//! [`external_id`] and [`delivery_id`] are how the gateway finds the accounts a delivery is for
//! and counts a repeat once: they read the delivery and trust nothing in it.

use jian_plugin_api::{
    AccountContext, AgentEvent, AgentId, HostError, ItemRef, PluginError, ToolError, WebhookRequest,
};
use serde_json::Value;

use crate::config::Config;
use crate::error::GithubError;
use crate::review;
use crate::webhook::{installation_of, translate};

/// The longest delivery id taken: GitHub's are 36-character UUIDs.
const MAX_DELIVERY_CHARS: usize = 64;

fn header<'r>(request: &'r WebhookRequest, name: &str) -> Option<&'r str> {
    request
        .headers
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

/// The installation a delivery says it is for, as the account's `externalId` reads.
pub(crate) fn external_id(request: &WebhookRequest) -> Option<String> {
    let payload: Value = serde_json::from_slice(&request.body).ok()?;
    installation_of(&payload).map(|id| id.to_string())
}

/// `X-GitHub-Delivery`, when it is an id: letters, digits and `-`, up to
/// [`MAX_DELIVERY_CHARS`].
pub(crate) fn delivery_id(request: &WebhookRequest) -> Option<String> {
    header(request, "x-github-delivery")
        .filter(|id| {
            !id.is_empty()
                && id.len() <= MAX_DELIVERY_CHARS
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .map(str::to_owned)
}

/// The item a notice is about: its kind begins with `pull_request.` or `issue.`.
fn item_of(kind: &str, notice: &Value) -> Option<ItemRef> {
    let item = match kind.split_once('.')?.0 {
        "pull_request" => "pull_request",
        "issue" => "issue",
        _ => return None,
    };
    Some(ItemRef {
        kind: item.to_owned(),
        id: crate::review::item_id(notice["repo"].as_str()?, notice["number"].as_u64()?),
    })
}

/// Tells the agents of the account what the delivery means, and asks for the review it wants.
pub(crate) async fn handle<'a>(
    ctx: &'a AccountContext<'a>,
    request: &'a WebhookRequest,
) -> Result<(), ToolError> {
    let Ok(payload) = serde_json::from_slice::<Value>(&request.body) else {
        return Ok(());
    };
    let event = header(request, "x-github-event").unwrap_or_default();
    let Some(heard) = translate(event, &payload) else {
        return Ok(());
    };
    let delivery = delivery_id(request);
    ctx.emit(AgentEvent {
        kind: heard.notice.kind.to_owned(),
        item: item_of(heard.notice.kind, &heard.notice.payload),
        key: delivery.map(|id| format!("gh:{id}")),
        payload: heard.notice.payload,
        agent: None,
    })
    .await?;
    let Some(target) = heard.review else {
        return Ok(());
    };
    let config = Config::parse(&ctx.account().config)?;
    let Some(agent) = config.review_agent else {
        return Ok(());
    };
    let target = (
        target.repo.as_str(),
        target.number,
        target.head_sha.as_str(),
    );
    // A refusal (the agent no longer reaches the installation) or an input that is no commit id
    // would be said again by a retry: the news stands and no review is asked.
    match review::ask(ctx, &AgentId::new(agent), target).await {
        Ok(_)
        | Err(
            GithubError::Input(_) | GithubError::Host(PluginError::Host(HostError::Refused(_))),
        ) => Ok(()),
        Err(error) => Err(error.into()),
    }
}
