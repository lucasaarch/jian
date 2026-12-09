//! Pull request tools: read one whole, merge, bring its branch up to date, comment and review.

use jian_plugin_api::{AccountContext, ActionDef, ActionOutcome, ActionRequest, ToolDef};
use serde_json::{Value, json};
use url::Url;

use crate::api::Api;
use crate::config::Config;
use crate::error::GithubError;
use crate::input::{self, optional, render, slim, slim_all};

/// The direct page action that changes a pull request's draft/open/closed status.
pub const SET_PULL_STATUS_ACTION: &str = "set_pull_status";

const PULL_FIELDS: &[&str] = &[
    "number",
    "title",
    "state",
    "draft",
    "merged",
    "mergeable",
    "mergeable_state",
    "user",
    "head",
    "base",
    "html_url",
    "body",
    "updated_at",
    "merged_by",
];
const SUMMARY_FIELDS: &[&str] = &[
    "number",
    "title",
    "state",
    "draft",
    "user",
    "head",
    "base",
    "html_url",
    "updated_at",
];

/// The tools of this file.
pub fn defs() -> Vec<ToolDef> {
    let repo = json!({ "type": "string", "description": "owner/name" });
    let number = json!({ "type": "integer", "minimum": 1 });
    vec![
        ToolDef {
            name: "list_pulls",
            description: "Lists a repository's pull requests (30 a page).".to_owned(),
            input_schema: json!({ "type": "object", "required": ["repo"], "properties": {
                "repo": repo, "state": { "enum": ["open", "closed", "all"] }, "page": number } }),
            read_only: true,
            machine: false,
            keywords: &["pr", "prs"],
        },
        ToolDef {
            name: "get_pull",
            description: "Reads a pull request whole: its state and whether it merges, its \
                reviews with their text, comments, and the checks on its head commit."
                .to_owned(),
            input_schema: json!({ "type": "object", "required": ["repo", "number"],
                "properties": { "repo": repo, "number": number } }),
            read_only: true,
            machine: false,
            keywords: &["pr", "prs"],
        },
        ToolDef {
            name: "merge_pull",
            description: "Merges a pull request. If GitHub refuses, the answer is GitHub's own \
                reason (a failing check, a required review, a conflict)."
                .to_owned(),
            input_schema: json!({ "type": "object", "required": ["repo", "number"], "properties": {
                "repo": repo, "number": number,
                "method": { "enum": ["merge", "squash", "rebase"] },
                "commit_title": { "type": "string" },
                "sha": { "type": "string", "description": "merge only if the head is still this commit" } } }),
            read_only: false,
            machine: false,
            keywords: &["pr", "prs"],
        },
        ToolDef {
            name: "update_pull_branch",
            description: "Merges the base branch into a pull request's branch. GitHub does it in \
                the background; the pull request stays open."
                .to_owned(),
            input_schema: json!({ "type": "object", "required": ["repo", "number"],
                "properties": { "repo": repo, "number": number } }),
            read_only: false,
            machine: false,
            keywords: &["pr", "prs"],
        },
        ToolDef {
            name: "review_pull",
            description: "Submits a review on a pull request.".to_owned(),
            input_schema: json!({ "type": "object", "required": ["repo", "number", "event"], "properties": {
                "repo": repo, "number": number,
                "event": { "enum": ["APPROVE", "REQUEST_CHANGES", "COMMENT"] },
                "body": { "type": "string" } } }),
            read_only: false,
            machine: false,
            keywords: &["pr", "prs"],
        },
    ]
}

/// Runs a pull request tool; `None` when `tool` is not one of them.
pub async fn call(api: &Api<'_>, tool: &str, v: &Value) -> Option<Result<String, GithubError>> {
    Some(match tool {
        "list_pulls" => list(api, v).await,
        "get_pull" => get(api, v).await,
        "merge_pull" => merge(api, v).await,
        "update_pull_branch" => update_branch(api, v).await,
        "review_pull" => review(api, v).await,
        _ => return None,
    })
}

/// The actions the pull request page can run directly on a GitHub item.
pub fn status_actions() -> Vec<ActionDef> {
    vec![ActionDef {
        id: SET_PULL_STATUS_ACTION.to_owned(),
        label: "Change pull request status".to_owned(),
        item_kinds: vec!["pull_request".to_owned()],
        needs_agent: false,
        opens_thread: false,
    }]
}

/// Changes a pull request's state using GitHub's draft conversion or open/closed operations.
pub async fn set_status(
    ctx: &AccountContext<'_>,
    request: &ActionRequest,
) -> Result<ActionOutcome, GithubError> {
    if request.action != SET_PULL_STATUS_ACTION || request.item.kind != "pull_request" {
        return Err(GithubError::Input(
            "this action changes a pull request status".to_owned(),
        ));
    }
    crate::review::item(ctx, &request.item)?;
    let Some((repo, number)) = crate::review::parse_item_id(&request.item.id) else {
        return Err(GithubError::Input(
            "the pull request id is owner/name#number".to_owned(),
        ));
    };
    let target = request.params["status"]
        .as_str()
        .filter(|state| matches!(*state, "draft" | "open" | "closed"))
        .ok_or_else(|| GithubError::Input("status must be draft, open or closed".to_owned()))?;
    let api = Api::new(ctx)?;
    let path = format!("/repos/{repo}/pulls/{number}");
    let current = api.get(&path, &[]).await?;
    if current["merged"].as_bool() == Some(true) {
        return Err(GithubError::Input(
            "a merged pull request cannot change status".to_owned(),
        ));
    }
    let state = current["state"].as_str().unwrap_or_default();
    let draft = current["draft"].as_bool() == Some(true);
    if matches!(
        (target, state, draft),
        ("draft", "open", true) | ("open", "open", false) | ("closed", "closed", _)
    ) {
        return Ok(ActionOutcome { sent: true });
    }
    match target {
        "draft" => {
            if state != "open" {
                return Err(GithubError::Input(
                    "only an open pull request can become a draft".to_owned(),
                ));
            }
            api.send("POST", &format!("{path}/convert-to-draft"), &[], None)
                .await?;
        }
        "open" if draft && state == "open" => {
            api.send("POST", &format!("{path}/ready_for_review"), &[], None)
                .await?;
        }
        "open" => {
            api.send("PATCH", &path, &[], Some(&json!({ "state": "open" })))
                .await?;
            if draft {
                api.send("POST", &format!("{path}/ready_for_review"), &[], None)
                    .await?;
            }
        }
        "closed" => {
            api.send("PATCH", &path, &[], Some(&json!({ "state": "closed" })))
                .await?;
        }
        _ => {
            return Err(GithubError::Input(
                "status must be draft, open or closed".to_owned(),
            ));
        }
    }
    Ok(ActionOutcome { sent: true })
}

/// Pull requests for Jian's GitHub page, grouped by the user's identity and the connected
/// installations. Installation tokens are only used for repositories each installation reaches.
pub async fn dashboard(
    ctx: &jian_plugin_api::AccountContext<'_>,
    query: &Value,
) -> Result<Value, GithubError> {
    let config = Config::parse(&ctx.account().config)?;
    let api = Api::new(ctx)?;
    if let Some((owner, repo, number)) = query["pull"].as_str().and_then(parse_pull_identity) {
        let pull = api
            .get(&format!("/repos/{owner}/{repo}/pulls/{number}"), &[])
            .await?;
        if pull.is_null() {
            return Ok(json!({ "pull": null }));
        }
        return Ok(json!({
            "pull": {
                "number": pull["number"],
                "title": pull["title"],
                "url": pull["html_url"],
                "repository": format!("{owner}/{repo}"),
                "author": pull["user"]["login"],
                "avatarUrl": pull["user"]["avatar_url"],
                "state": if pull["merged"].as_bool() == Some(true) { "merged" } else { pull["state"].as_str().unwrap_or("open") },
                "draft": pull["draft"],
                "merged": pull["merged"],
                "body": pull["body"],
                "createdAt": pull["created_at"],
                "updatedAt": pull["updated_at"],
                "head": { "ref": pull["head"]["ref"], "sha": pull["head"]["sha"] },
                "base": { "ref": pull["base"]["ref"] },
                "additions": pull["additions"],
                "deletions": pull["deletions"],
                "changedFiles": pull["changed_files"],
                "reviewers": pull["requested_reviewers"],
                "labels": pull["labels"],
            }
        }));
    }
    let identity = query["identity"].as_str().unwrap_or_default();
    let search = query["search"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(200)
        .collect::<String>();
    let sections = query["sections"]
        .as_str()
        .unwrap_or("authored,my-review,team-review")
        .split(',')
        .filter(|section| {
            matches!(
                *section,
                "recent" | "authored" | "my-review" | "team-review" | "merged" | "search"
            )
        });
    let mut result = serde_json::Map::new();
    for section in sections {
        if section == "search" {
            let mut pulls = Vec::new();
            if let Some((owner, repo, number)) = parse_pull_link(&search)
                && owner.eq_ignore_ascii_case(&config.login)
            {
                let path = format!("/repos/{owner}/{repo}/pulls/{number}");
                let pull = api.get(&path, &[]).await?;
                if !pull.is_null() {
                    pulls.push(json!({
                        "number": pull["number"],
                        "title": pull["title"],
                        "url": pull["html_url"],
                        "repository": format!("{owner}/{repo}"),
                        "author": pull["user"]["login"],
                        "avatarUrl": pull["user"]["avatar_url"],
                        "updatedAt": pull["updated_at"],
                        "state": pull["state"],
                        "draft": pull["draft"],
                        "merged": pull["merged"],
                    }));
                }
            }
            result.insert(section.to_owned(), Value::Array(pulls));
            continue;
        }
        let Some(q) = dashboard_query(
            section,
            identity,
            &config.login,
            &search,
            ctx.account().config["accountType"].as_str(),
        ) else {
            result.insert(section.to_owned(), json!([]));
            continue;
        };
        let answer = api
            .get(
                "/search/issues",
                &[
                    ("q", q),
                    ("per_page", "30".to_owned()),
                    ("page", "1".to_owned()),
                ],
            )
            .await?;
        let Some(items) = answer["items"].as_array() else {
            result.insert(section.to_owned(), json!([]));
            continue;
        };
        let mut pulls = Vec::new();
        for item in items {
            if item["pull_request"].is_null() {
                continue;
            }
            if section == "team-review" {
                let Some((repo, number)) = search_pull_path(item, &config.api_base) else {
                    continue;
                };
                let detail = api.get(&format!("{repo}/pulls/{number}"), &[]).await?;
                if detail["requested_teams"]
                    .as_array()
                    .is_none_or(std::vec::Vec::is_empty)
                {
                    continue;
                }
            }
            pulls.push(json!({
                "number": item["number"],
                "title": item["title"],
                "url": item["html_url"],
                "repository": repository_name(item, &config.api_base),
                "author": item["user"]["login"],
                "avatarUrl": item["user"]["avatar_url"],
                "updatedAt": item["updated_at"],
                "state": item["state"],
                "draft": item["draft"],
                "merged": section == "merged"
                    || item["pull_request"]["merged_at"].is_string(),
            }));
        }
        result.insert(section.to_owned(), Value::Array(pulls));
    }
    Ok(json!({ "sections": result }))
}

fn parse_pull_identity(identity: &str) -> Option<(String, String, u64)> {
    let mut parts = identity.split('/');
    let owner = parts.next()?;
    let repo = parts.next()?;
    let number = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some()
        || !crate::config::is_name(owner)
        || !crate::config::is_name(repo)
        || number == 0
    {
        return None;
    }
    Some((owner.to_owned(), repo.to_owned(), number))
}

fn dashboard_query(
    section: &str,
    identity: &str,
    installation_login: &str,
    search: &str,
    account_type: Option<&str>,
) -> Option<String> {
    let base = match section {
        "recent" => "is:pr is:open sort:updated-desc".to_owned(),
        "authored" if !identity.is_empty() => format!("is:pr is:open author:{identity}"),
        "my-review" if !identity.is_empty() => {
            format!("is:pr is:open review-requested:{identity}")
        }
        "team-review" if account_type == Some("Organization") => {
            format!("is:pr is:open org:{installation_login} sort:updated-desc")
        }
        "merged" => "is:pr is:merged sort:updated-desc".to_owned(),
        _ => return None,
    };
    let search = search.trim();
    Some(if search.is_empty() {
        base
    } else {
        format!("{base} {search}")
    })
}

fn search_pull_path(item: &Value, api_base: &str) -> Option<(String, u64)> {
    let repository = item["repository_url"].as_str()?.strip_prefix(api_base)?;
    let mut parts = repository.trim_matches('/').split('/');
    if parts.next()? != "repos" {
        return None;
    }
    let owner = parts.next()?;
    let name = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let number = item["number"].as_u64()?;
    Some((format!("/repos/{owner}/{name}"), number))
}

fn repository_name(item: &Value, api_base: &str) -> String {
    item["repository_url"]
        .as_str()
        .and_then(|url| url.strip_prefix(api_base))
        .map(|path| path.trim_start_matches("/repos/").to_owned())
        .unwrap_or_default()
}

fn parse_pull_link(link: &str) -> Option<(String, String, u64)> {
    let url = Url::parse(link.trim()).ok()?;
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let mut parts = url.path_segments()?;
    let owner = parts.next()?;
    let repo = parts.next()?;
    if parts.next()? != "pull" {
        return None;
    }
    if !crate::config::is_name(owner) || !crate::config::is_name(repo) {
        return None;
    }
    let number = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    (number > 0).then(|| (owner.to_owned(), repo.to_owned(), number))
}

async fn list(api: &Api<'_>, v: &Value) -> Result<String, GithubError> {
    let path = format!("{}/pulls", input::repo_path(v)?);
    let state = optional(v, "state").unwrap_or("open").to_owned();
    let query = [
        ("state", state),
        ("per_page", "30".to_owned()),
        ("page", input::page(v)),
    ];
    let answer = api.get(&path, &query).await?;
    Ok(render(&slim_all(&answer, SUMMARY_FIELDS)))
}

/// The pull request with what a reviewer reads next to it. The checks are of the head commit
/// as GitHub has it now; the reviews keep their text.
async fn get(api: &Api<'_>, v: &Value) -> Result<String, GithubError> {
    let repo = input::repo_path(v)?;
    let number = input::number(v, "number")?;
    let pull = api.get(&format!("{repo}/pulls/{number}"), &[]).await?;
    let per = [("per_page", "100".to_owned())];
    let reviews = api
        .get(&format!("{repo}/pulls/{number}/reviews"), &per)
        .await?;
    let comments = api
        .get(&format!("{repo}/issues/{number}/comments"), &per)
        .await?;
    let inline = api
        .get(&format!("{repo}/pulls/{number}/comments"), &per)
        .await?;
    let sha = pull["head"]["sha"].as_str().unwrap_or_default();
    let checks = if sha.is_empty() {
        Value::Null
    } else {
        api.get(&format!("{repo}/commits/{sha}/check-runs"), &per)
            .await?
    };
    Ok(render(&json!({
        "pull": slim(&pull, PULL_FIELDS),
        "reviews": slim_all(&reviews, &["user", "state", "body", "commit_id", "submitted_at"]),
        "comments": slim_all(&comments, &["user", "body", "created_at"]),
        "review_comments": slim_all(&inline, &["user", "path", "line", "body"]),
        "checks": slim_all(&checks["check_runs"], &["name", "status", "conclusion"]),
    })))
}

async fn merge(api: &Api<'_>, v: &Value) -> Result<String, GithubError> {
    let repo = input::repo_path(v)?;
    let number = input::number(v, "number")?;
    let mut body = json!({ "merge_method": optional(v, "method").unwrap_or("merge") });
    for key in ["commit_title", "sha"] {
        if let Some(value) = optional(v, key) {
            body[key] = json!(value);
        }
    }
    // A refusal (405, 409) is GitHub's reason as it is, in `GithubError::Api`.
    let answer = api
        .send(
            "PUT",
            &format!("{repo}/pulls/{number}/merge"),
            &[],
            Some(&body),
        )
        .await?;
    if answer["merged"].as_bool() == Some(true) {
        Ok(format!(
            "merged: {}",
            answer["sha"].as_str().unwrap_or_default()
        ))
    } else {
        Err(GithubError::Input(format!(
            "GitHub did not merge it: {}",
            answer["message"].as_str().unwrap_or("no reason given")
        )))
    }
}

/// GitHub answers 202 "updating" at once and moves the head later. The state told back is read
/// from the pull request, so it never says merged for a branch that was only updated.
async fn update_branch(api: &Api<'_>, v: &Value) -> Result<String, GithubError> {
    let repo = input::repo_path(v)?;
    let number = input::number(v, "number")?;
    let asked = api
        .send(
            "PUT",
            &format!("{repo}/pulls/{number}/update-branch"),
            &[],
            Some(&json!({})),
        )
        .await?;
    let pull = api.get(&format!("{repo}/pulls/{number}"), &[]).await?;
    Ok(format!(
        "{} The pull request is {}{}.",
        asked["message"].as_str().unwrap_or("Update requested."),
        pull["state"].as_str().unwrap_or("open"),
        if pull["merged"].as_bool() == Some(true) {
            " and merged"
        } else {
            ", not merged"
        },
    ))
}

async fn review(api: &Api<'_>, v: &Value) -> Result<String, GithubError> {
    let repo = input::repo_path(v)?;
    let number = input::number(v, "number")?;
    let event = input::text(v, "event")?;
    if !matches!(event, "APPROVE" | "REQUEST_CHANGES" | "COMMENT") {
        return Err(GithubError::Input(
            "`event` is APPROVE, REQUEST_CHANGES or COMMENT".to_owned(),
        ));
    }
    let mut body = json!({ "event": event });
    if let Some(text) = optional(v, "body") {
        body["body"] = json!(text);
    } else if event != "APPROVE" {
        return Err(GithubError::Input(
            "a review that is not an approval needs a `body`".to_owned(),
        ));
    }
    let made = api
        .send(
            "POST",
            &format!("{repo}/pulls/{number}/reviews"),
            &[],
            Some(&body),
        )
        .await?;
    Ok(format!(
        "review {} submitted: {}",
        made["id"],
        made["state"].as_str().unwrap_or_default()
    ))
}
