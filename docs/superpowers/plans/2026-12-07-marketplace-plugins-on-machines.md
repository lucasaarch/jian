# Marketplace Plugins on Machines Implementation Plan

**Goal:** Run marketplace plugins on the worker that holds the conversation's project.

**Architecture:** Resolve and pin complete packages in the Cloud. Synchronize them to the selected
worker before compiling the run's capabilities, then dispatch mapped hooks to that worker.

**Tech Stack:** Rust, PostgreSQL, Jian worker protocol, React.

**Spec:** [Marketplace plugins on machines](../specs/2026-12-07-marketplace-plugins-on-machines-design.md)

- [x] Define and validate a bounded package of regular files, including binaries and executable bits.
- [x] Serve packages from Jian Cloud from the pinned source tree. Keep previews lightweight.
- [x] Extract a validated package into a versioned directory atomically on the worker.
- [x] Attach validated packages to install and update transactions. Backfill legacy pins on an
      explicit download. Background runs use persisted packages without a Cloud session.
- [x] Add tenant-isolated package delivery to the worker's package store. Generate protocol
      declarations and use capability negotiation for older workers.
- [x] Reuse conversation machine resolution for readiness. Filter marketplace Skills and connectors
      before composing the run. Keep the chosen machine for a run with those capabilities.
- [ ] Map supported hooks from the two marketplace formats to run events. Cover the project working
      directory, failure, cancellation and duplicate delivery.
- [x] Offer download to this machine in the desktop UI with pending and error feedback.
- [ ] Show per-machine readiness in the plugin page and exercise reconnect and restore paths.

Hook execution needs a project directory on the chosen machine. The current project context
contains repository references and attachments, and the connected shell defaults to its home
directory. Define how a conversation selects a local checkout before wiring automatic hooks to
run events.
