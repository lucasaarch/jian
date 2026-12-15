// The contact lease aborts on completion, cancellation and loss of authorization.
// Presence is ephemeral. Never delay or retry a message because a provider rejected it.
export function maintainTyping(
  signal: AbortSignal,
  notify: () => Promise<unknown>,
  pause?: () => Promise<unknown>,
) {
  if (signal.aborted) return;
  let pending = false;
  async function refresh() {
    if (pending || signal.aborted) return;
    pending = true;
    try {
      await notify();
    } catch {
      // A later refresh can recover without affecting the turn.
    } finally {
      pending = false;
    }
  }
  // Refresh before Telegram's five-second typing window expires.
  const timer = setInterval(refresh, 4000);
  timer.unref();
  signal.addEventListener(
    'abort',
    () => {
      clearInterval(timer);
      void pause?.().catch(() => {});
    },
    { once: true },
  );
  void refresh();
}
