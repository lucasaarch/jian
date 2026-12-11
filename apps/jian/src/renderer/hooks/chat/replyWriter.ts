const TICK_MS = 32;
const LAST_WORD_MS = 700;
const LONGEST_WORD = 40;

// Reveal whole words when possible, accelerating to catch up with longer bursts of text.
function nextShown(text: string, shown: number, streaming: boolean) {
  const remaining = text.length - shown;
  const end = shown + Math.max(3, Math.ceil(remaining * 0.16));
  if (!streaming && end >= text.length) return text.length;
  const before = text.slice(shown, end).search(/\s\S*$/);
  if (before >= 0) return shown + before + 1;
  const after = text.slice(end).search(/\s/);
  if (after >= 0) return end + after + 1;
  return !streaming || remaining > LONGEST_WORD ? text.length : shown;
}

export function createReplyWriter(publish: () => void, still: boolean) {
  let target = '';
  let visible = '';
  let streaming = true;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled: (() => void) | undefined;

  function stop() {
    stopped = true;
    clearTimeout(timer);
    settled?.();
  }

  function show(text: string) {
    if (visible === text) return;
    visible = text;
    publish();
  }

  function tick() {
    timer = undefined;
    if (stopped) return;
    if (still || document.hidden) {
      show(target);
      if (!streaming) stop();
      return;
    }
    if (visible === target) {
      if (!streaming) timer = setTimeout(stop, LAST_WORD_MS);
      return;
    }
    const end = nextShown(target, visible.length, streaming);
    if (end === visible.length) return;
    show(target.slice(0, end));
    if (visible !== target || !streaming) timer = setTimeout(tick, TICK_MS);
  }

  return {
    get visible() {
      return visible;
    },
    update(text: string) {
      if (stopped || text === target) return;
      target = text;
      // A replay can replace an interrupted answer with a different one.
      if (!target.startsWith(visible)) {
        let shared = 0;
        while (shared < visible.length && visible[shared] === target[shared]) shared += 1;
        show(target.slice(0, shared));
      }
      if (still || document.hidden) show(target);
      else timer ??= setTimeout(tick, TICK_MS);
    },
    reveal() {
      if (!stopped) show(target);
    },
    finish() {
      if (stopped || !target) return Promise.resolve();
      streaming = false;
      clearTimeout(timer);
      return new Promise<void>((resolve) => {
        settled = resolve;
        tick();
      });
    },
    stop,
  };
}
