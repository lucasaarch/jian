/** The least that is shown at a time, and the share of what is behind. */
const LEAST = 3;
const SHARE = 0.16;
/** A word longer than this is not waited for. */
const LONGEST_WORD = 40;

/**
 * How much of `text` is shown next, of which `shown` is: the more it is behind, the more at once, so
 * it keeps up with whoever writes. It ends on a whole word, as far as there is one.
 */
export function nextShown(text: string, shown: number, writing: boolean): number {
  const behind = text.length - shown;
  if (behind <= 0 || document.hidden) return text.length;
  const end = shown + Math.max(LEAST, Math.ceil(behind * SHARE));
  if (!writing && end >= text.length) return text.length;
  const before = text.slice(shown, end).search(/\s\S*$/);
  if (before >= 0) return shown + before + 1;
  const after = text.slice(end).search(/\s/);
  if (after >= 0) return end + after + 1;
  if (!writing) return text.length;
  return behind > LONGEST_WORD ? text.length : shown;
}

/**
 * Markdown that stops half way, closed: its last line reads as what it is going to be, instead of
 * turning from stars into bold once the other two come.
 */
export function mended(text: string): string {
  // Within a block of code nothing is to be closed.
  if ((text.match(/^\s*```/gm)?.length ?? 0) % 2 === 1) return text;
  const start = text.lastIndexOf('\n') + 1;
  const line = text.slice(start).replace(/(\*{1,2}|_{1,2}|`)$/, (marks, _, at, whole) =>
    // One that closes what is open stays; one that only opens has nothing in it yet.
    whole.slice(0, at).split(marks).length % 2 === 0 ? marks : '',
  );
  const closed = /^\s*$/.test(line) ? line : line.trimEnd();
  if (closed.split('`').length % 2 === 0) return `${text.slice(0, start)}${closed}\``;
  if (closed.split('**').length % 2 === 0) return `${text.slice(0, start)}${closed}**`;
  return text.slice(0, start) + line;
}
