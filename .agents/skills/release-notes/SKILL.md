---
name: release-notes
description: Prepare Jian release information and use the current GitHub release workflow.
---

# Release notes

The Publish workflow creates GitHub release notes from merged pull requests when a version tag is
pushed. Write clear pull request titles and descriptions that explain user-visible changes. Keep
implementation details out unless they affect a user. Verify that generated notes are accurate and
complete before the release is published.

A pushed `v`-prefixed semantic-version tag starts cross-platform desktop packaging. After all
packages succeed, the workflow creates a GitHub release with generated notes and the installers. A
manual Publish workflow run packages selected desktop targets for testing and does not publish a
release.

Do not create or push tags, publish, or withdraw releases unless asked. For a withdrawal, use the
Rollback workflow and review the selected version, restored release, and deletion choice carefully.
