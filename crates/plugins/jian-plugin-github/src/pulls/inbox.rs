//! Sidebar summaries. REST issue search also transfers the full PR description, labels and user
//! profiles. Only an organization-only team section needs pending reviewers for local filtering.

use serde_json::{Value, json};

use crate::api::Api;
use crate::error::GithubError;

const INBOX: &str = r"
query PullRequestInbox($query: String!, $withTeams: Boolean!) {
  search(type: ISSUE, first: 30, query: $query) {
    nodes {
      ... on PullRequest {
        number title url updatedAt isDraft state merged
        repository { nameWithOwner }
        author { login avatarUrl }
        reviewRequests(first: 100) @include(if: $withTeams) {
          nodes { requestedReviewer { __typename } }
          pageInfo { hasNextPage }
        }
      }
    }
  }
}";

pub(super) async fn list(
    api: &Api<'_>,
    query: &str,
    with_teams: bool,
) -> Result<Vec<Value>, GithubError> {
    let data = api
        .graphql(INBOX, json!({ "query": query, "withTeams": with_teams }))
        .await?;
    let nodes = data["search"]["nodes"].as_array().ok_or_else(|| {
        GithubError::Input("GitHub did not return the pull request search results.".to_owned())
    })?;
    let mut pulls = Vec::new();
    for pull in nodes {
        let (Some(repository), Some(number)) = (
            pull["repository"]["nameWithOwner"].as_str(),
            pull["number"].as_u64(),
        ) else {
            continue;
        };
        if with_teams && !team_requested(api, pull, repository, number).await? {
            continue;
        }
        pulls.push(json!({
            "repository": repository, "number": number, "title": pull["title"],
            "url": pull["url"], "author": pull["author"]["login"],
            "avatarUrl": pull["author"]["avatarUrl"], "updatedAt": pull["updatedAt"],
            "draft": pull["isDraft"], "state": if pull["state"] == "OPEN" { "open" } else { "closed" },
            "merged": pull["merged"],
        }));
    }
    Ok(pulls)
}

async fn team_requested(
    api: &Api<'_>,
    pull: &Value,
    repository: &str,
    number: u64,
) -> Result<bool, GithubError> {
    let reviews = &pull["reviewRequests"];
    let mut requested = reviews["nodes"].as_array().is_some_and(|nodes| {
        nodes.iter().any(|node| {
            matches!(
                node["requestedReviewer"]["__typename"].as_str(),
                Some("Team" | "EnterpriseTeam")
            )
        })
    });
    // An exceptional pull with over 100 pending reviewers can still have its first team
    // beyond the GraphQL page. REST returns the requested teams as a separate array.
    if !requested && reviews["pageInfo"]["hasNextPage"].as_bool() == Some(true) {
        let detail = api
            .get(&format!("/repos/{repository}/pulls/{number}"), &[])
            .await?;
        requested = detail["requested_teams"]
            .as_array()
            .is_some_and(|teams| !teams.is_empty());
    }
    Ok(requested)
}
