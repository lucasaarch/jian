# GitHub Plugin Skills Implementation Plan

> **For agentic workers:** Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the GitHub plugin's generic workflow skill with focused guidance for pull requests, issues, and local repository work.

**Architecture:** Keep the existing plugin-provided skill mechanism and replace its single static `PluginSkill` entry with three workflow-specific entries. All entries use the supported `github__*` tool requirement and include only behavior grounded in the current GitHub plugin tools.

**Tech Stack:** Rust, `jian-plugin-api::PluginSkill`.

**Spec:** `docs/superpowers/specs/2026-12-08-github-plugin-skills-design.md`

## Global Constraints

- Keep this change in the GitHub plugin's existing `skills()` declaration.
- Keep the skill content in English, matching the Jian product language.
- Use the existing `github__*` tool family; the plugin API supports trailing-prefix patterns.
- Do not add GitHub tools or claim the current `get_pull` returns a code diff.
- Do not add or run tests unless requested; verify formatting, compilation, and the final diff.

## Review Focus

- **Tool mapping:** Each workflow names only tools that exist in `pulls::defs`, `issues::defs`, or `machine::def`.
- **Pull request evidence:** The skill distinguishes PR metadata/checks from the actual code diff, which `get_pull` does not return.
- **Issue vs. PR routing:** The issue skill notes that `list_issues` excludes pull requests.
- **Installation ownership:** Repository work checks that a connected GitHub App installation owns the repository.
- **State changes:** Review, comment, merge, issue changes, and pushes are instructed only when the user requests that operation.

---

### Task 1: Replace the generic GitHub skill

**Files:**
- Modify: `crates/plugins/jian-plugin-github/src/lib.rs` in `GithubPlugin::skills()`

**Interfaces:**
- Consumes: Existing `PluginSkill` type, GitHub tool definitions, and the approved design.
- Produces: Three plugin skills named `github-pull-requests`, `github-issues`, and `github-repository-work`, each using `requires_tools: &["github__*"]`.

- [ ] Replace the current `github-workflows` entry with three focused skills.
- [ ] In Pull Requests, map discovery and inspection to `list_pulls`/`get_pull`; map comments, reviews, branch updates, and merges to their corresponding tools. Require actual code evidence for code-review conclusions and disclose when the diff cannot be accessed.
- [ ] In Issues, map search/read and write actions to `list_issues`, `get_issue`, `create_issue`, `edit_issue`, `comment`, and `close_issue`; state that issue listing excludes PRs and avoid invented parent/label/assignee choices.
- [ ] In Repository Work, guide authenticated clone/fetch/pull/push with `github_git`; verify the repository owner against the connected installation, inspect the checkout before operations, and keep force or tag pushes behind an explicit request.
- [ ] Keep the already-present `page_identity` and `page_data` code in this file intact.
- [ ] Run `cargo fmt -p jian-plugin-github -- --check` and `cargo check -p jian-plugin-github`.
- [ ] Review `git diff --check` and inspect the final diff to confirm the three names, descriptions, tool requirements, and instructions match the approved design.

---

## Self-review

- The task covers all three skills in the approved spec and changes only the existing skill declaration.
- The tool names and limitations were checked against the current GitHub plugin definitions.
- Verification avoids the repository-wide `make check` and adds/runs no tests.
