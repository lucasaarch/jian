# Marketplace load error toasts

Status: design, 2026-12-07. Small panel change.

## Intent

When marketplace or installed-plugin reads fail, tell the owner in a short toast instead of leaving
technical HTTP errors in red panels. Keep recovery available from the notification.

## Goals

- Use the existing global Sonner toaster.
- Show a friendly message for each failed read and a **Retry** action that refetches that query.
- For HTTP 404, explain that this gateway may need an update; for other failures, ask the owner to
  try again.
- Do not display raw HTTP status text or raw server error messages in this page.

## Non-goals and anti-goals

- Do not change gateway or Cloud error responses, retry policy, or marketplace access.
- Do not hide successful marketplace or installed-plugin data when the other query fails.
- Do not keep persistent error panels after moving the message to a toast.

## Approaches

- **A. Toast with Retry action (chosen).** Uses the existing toaster and preserves the current
  recovery action without occupying page space. The owner chose this approach.
- **B. Dismissible toast only.** Simpler, but removes the direct retry that the current panels
  provide.

## Calls for implementation

- Map each query's failure to brief, user-facing English copy; use a gateway-update hint for 404.
- Fire the toast when a query transitions to an error, avoiding duplicate notifications on rerender.
- Keep each query's retry accessible as the toast's action.
- Verify the marketplace stories or focused frontend checks for failure and retry behavior.
