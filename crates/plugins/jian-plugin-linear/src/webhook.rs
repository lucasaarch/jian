//! What a Linear delivery means for agents. The relay has verified the delivery (its signature and
//! timestamp) before the gateway hands it to the plugin, so this only translates.
//!
//! What an agent is told holds ids, a team-key identifier (`ENG-12`) and a Linear address, never
//! the title, description or comment text, which strangers can write.

use serde_json::{Value, json};

use crate::ids::{id as plain_id, identifier};

/// The Linear workspace a delivery says it is from: the account's `externalId`.
#[must_use]
pub fn organization_of(payload: &Value) -> Option<&str> {
    payload["organizationId"].as_str().and_then(plain_id)
}

/// What a delivery means for agents.
#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    /// `issue.created`, `issue.assigned` or `comment.created`.
    pub kind: &'static str,
    /// Ids and addresses only.
    pub payload: Value,
}

fn id(value: &Value) -> Option<&str> {
    value.as_str().and_then(plain_id)
}

/// A Linear issue link without its trailing slug: the slug is the issue's title, which a
/// stranger wrote, so only `https://linear.app/<workspace>/issue/<ID>` is kept.
fn link(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|u| u.len() <= 300 && u.starts_with("https://linear.app/"))
        .map(|u| u.match_indices('/').nth(5).map_or(u, |(end, _)| &u[..end]))
}

/// The notice a delivery makes, or `None` when it means nothing to an agent: another kind of
/// event, an update that did not assign anyone, or something an app (this one included) did, so
/// an agent's own comment does not wake it again.
#[must_use]
pub fn translate(payload: &Value) -> Option<Notice> {
    if payload["actor"]["type"] == "application" {
        return None;
    }
    let data = &payload["data"];
    let actor = id(&payload["actor"]["id"]);
    let url = link(&payload["url"]);
    match (payload["type"].as_str()?, payload["action"].as_str()?) {
        ("Issue", "create") => Some(Notice {
            kind: "issue.created",
            payload: json!({
                "issueId": id(&data["id"])?,
                "identifier": identifier(data["identifier"].as_str()),
                "teamId": id(&data["teamId"]),
                "actorId": actor,
                "url": url,
            }),
        }),
        ("Issue", "update") => {
            // `updatedFrom` lists what changed; an assignment is `assigneeId` in it, with a new
            // value now in `data`.
            payload["updatedFrom"].get("assigneeId")?;
            Some(Notice {
                kind: "issue.assigned",
                payload: json!({
                    "issueId": id(&data["id"])?,
                    "identifier": identifier(data["identifier"].as_str()),
                    "assigneeId": id(&data["assigneeId"])?,
                    "actorId": actor,
                    "url": url,
                }),
            })
        }
        ("Comment", "create") => Some(Notice {
            kind: "comment.created",
            payload: json!({
                "issueId": id(&data["issueId"])?,
                "commentId": id(&data["id"])?,
                "actorId": actor,
                "url": url,
            }),
        }),
        _ => None,
    }
}
