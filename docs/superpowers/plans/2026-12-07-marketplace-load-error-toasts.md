# Marketplace load error toasts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace persistent marketplace loading error panels with friendly Sonner toasts that can retry the failed query.

**Architecture:** Keep error presentation in `MarketplaceBrowser`, where both read queries and retry functions are available. Map 404 gateway errors to update guidance and other failures to a short retry message; leave API behavior unchanged.

**Tech Stack:** React, TanStack Query, Sonner, Storybook play stories, TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-07-marketplace-load-error-toasts-design.md`

## Global Constraints

- UI copy is English.
- Keep the existing global Toaster and query retry policy.
- Never display raw HTTP status text or server error messages in these read failures.

## Review Focus

- A 404 from an older gateway tells the owner the gateway may need an update; cover in the 404 story.
- A non-404 marketplace error offers a retry; update `MarketplaceLoadFailure`.
- An installed-plugin query failure has its own friendly message and retry; add a story for it.
- Retrying only reruns the failed query and leaves successful data available; assert the relevant API method is called again.

---

### Task 1: Marketplace and installed-plugin read failures

**Files:**
- Modify: `apps/jian/src/components/plugins/MarketplaceBrowser.tsx`
- Modify: `apps/jian/src/components/plugins/MarketplaceBrowser.stories.tsx`

**Interfaces:**
- Consume `GatewayError.status` from `apps/jian/src/platform/gatewayApi.ts`.
- Use Sonner `toast.error(message, { action: { label, onClick } })` with each query's existing `refetch`.

- [x] **Step 1: Update the failure stories first.** Make `MarketplaceLoadFailure` expect a friendly toast and click its **Retry** action; add stories for HTTP 404 guidance and installed-plugin retry.
- [ ] **Step 2: Verify the stories expose the expected messages and retry calls.** The preview rendered the friendly toast and Retry action. Storybook displayed “Component test failed”; the interaction panel could not be inspected reliably, so the play results remain unconfirmed.
- [x] **Step 3: Replace inline error panels with error-triggered toasts.** Use an effect keyed by each query error so rerenders do not repeat notifications. Map `GatewayError` 404 to the gateway-update hint, use distinct friendly fallback copy for marketplaces and installed plugins, and make **Retry** call only that query's `refetch`.
- [x] **Step 4: Run `pnpm --filter @jian/app build:web` and `pnpm exec biome check apps/jian/src/components/plugins/MarketplaceBrowser.tsx apps/jian/src/components/plugins/MarketplaceBrowser.stories.tsx --error-on-warnings`.** Both must pass.
