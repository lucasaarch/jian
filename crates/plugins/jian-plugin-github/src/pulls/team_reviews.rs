//! Read the pending reviewers together with the most recently updated organization pulls.
//! Reading each pull through REST made one inbox load wait for up to 30 extra round trips.

use serde_json::{Value, json};

use crate::api::Api;
use crate::error::GithubError;

const TEAM_REVIEWS: &str = r"
query TeamReviewInbox($query: String!) {
  search(type: ISSUE, first: 30, query: $query) {
    nodes {
      ... on PullRequest {
        number title url updatedAt isDraft
        repository { nameWithOwner }
        author { login avatarUrl }
        reviewRequests(first: 100) {
          nodes { requestedReviewer { __typename } }
          pageInfo { hasNextPage }
        }
      }
    }
  }
}";

pub(super) async fn list(api: &Api<'_>, query: &str) -> Result<Vec<Value>, GithubError> {
    let data = api.graphql(TEAM_REVIEWS, json!({ "query": query })).await?;
    let nodes = data["search"]["nodes"].as_array().ok_or_else(|| {
        GithubError::Input("GitHub returned no search results for team reviews.".to_owned())
    })?;
    let mut pulls = Vec::new();
    for pull in nodes {
        let (Some(repository), Some(number)) = (
            pull["repository"]["nameWithOwner"].as_str(),
            pull["number"].as_u64(),
        ) else {
            continue;
        };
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
        if requested {
            pulls.push(json!({
                "repository": repository, "number": number, "title": pull["title"],
                "url": pull["url"], "author": pull["author"]["login"],
                "avatarUrl": pull["author"]["avatarUrl"], "updatedAt": pull["updatedAt"],
                "draft": pull["isDraft"], "state": "open", "merged": false,
            }));
        }
    }
    Ok(pulls)
}
