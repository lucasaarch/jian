# GitHub Plugin Skills Design

## Intent

Replace the current generic `GitHub Workflows` plugin skill with three useful skills that teach agents how to use Jian's real GitHub tools for pull requests, issues, and local repository work.

## Goals

- Make each skill activate for a recognizable GitHub workflow and name the tools that perform it.
- Preserve the GitHub App's installation model: select the connected installation that owns the repository; do not assume it identifies a user inside an organization installation.
- Keep reads distinct from actions that create, edit, comment, review, close, merge, pull, or push.
- Make agents report the repository and item acted on, plus the result returned by GitHub.
- Keep each skill concise, self-contained, and useful in the existing skill UI and run prompt.

## Non-goals

- Add or change GitHub API tools, authentication, repository access, or the Pull Requests page.
- Claim that a pull request's code was reviewed when only metadata, checks, or comments were available.
- Create a global user skill outside the GitHub plugin.

## Approaches

1. **One expanded GitHub skill** — smallest catalog, but continues to mix issue handling, PR review, and local Git operations.
2. **Three workflow skills (selected)** — Pull Requests, Issues, and Repository Work. Each describes a complete task using the tools that already exist. This matches the three distinct tool areas in the plugin while keeping the catalog manageable.
3. **One skill per tool** — maximum granularity, but separates steps that belong to one task and repeats guidance.

## Proposed skills

- **Pull Requests** (`github-pull-requests`): use `list_pulls` and `get_pull` to find and inspect a PR; use `comment`, `review_pull`, `update_pull_branch`, and `merge_pull` only for the requested action. `get_pull` returns PR state, checks, reviews, and comments, but not the code diff. The skill must require inspecting the actual changed code when it is available and state the limitation when it is not; it must not make a code-review verdict from metadata alone.
- **Issues** (`github-issues`): use `list_issues` and `get_issue` to search and read; use `create_issue`, `edit_issue`, `comment`, and `close_issue` for requested changes. Explain that `list_issues` excludes pull requests, and never infer a parent issue or unrequested labels/assignees.
- **Repository Work** (`github-repository-work`): use `github_git` for authenticated clone, fetch, pull, and push operations. Confirm the repository owner matches a connected installation; inspect the checkout and branch before acting; keep force-push and tag pushes behind an explicit request; use ordinary local Git for other local operations.

All three skills will require the existing `github__*` tool family because the plugin API supports trailing-prefix tool patterns rather than selecting individual tool suffixes. Skill descriptions will distinguish when each one applies.

## Constraints and verification

- Implement as three `PluginSkill` entries in the GitHub plugin's existing `skills()` declaration; do not add supporting files unless the implementation reveals a concrete need.
- Preserve the current account naming and tool dispatch model.
- Verify formatting and Rust compilation, inspect the plugin catalog output for all three skills and their tool requirements, and review the final diff. Do not add or run tests unless requested.

## Decisions

- The user approved the three-workflow split.
- The scope is skill content only; missing capabilities such as a PR diff reader remain explicit limitations rather than being simulated by instructions.
- Skill contents remain plugin-provided instructions, not separate global skills.
