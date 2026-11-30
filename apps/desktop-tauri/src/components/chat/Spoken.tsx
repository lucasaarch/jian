import { useReducedMotion } from 'motion/react';
import { useEffect, useState } from 'react';
import { mended, nextShown } from '../../lib/writing';
import { Markdown } from './Markdown';

/** How often more of it is shown: often enough to look as if it never stopped. */
const TICK_MS = 32;
/** How long the last word takes to come in. */
const LAST_WORD_MS = 700;
/** Come to when this much was said, it is shown at once, and only what is said next comes in. */
const ALREADY_SAID = 400;

/** What an agent says. Heard from the start, it is written word by word, also once it is whole. */
export function Spoken({
  text,
  writing,
  onWriting,
}: {
  text: string;
  writing: boolean;
  onWriting?: (writing: boolean) => void;
}) {
  const [heard] = useState(writing);
  const still = useReducedMotion() ?? false;
  return heard && !still ? (
    <Written text={text} writing={writing} onWriting={onWriting} />
  ) : (
    <Markdown text={text} />
  );
}

function Written({
  text,
  writing,
  onWriting,
}: {
  text: string;
  writing: boolean;
  onWriting?: (writing: boolean) => void;
}) {
  const [shown, setShown] = useState(() => (text.length > ALREADY_SAID ? text.length : 0));
  const [settled, setSettled] = useState(false);
  const behind = shown < text.length;

  useEffect(() => {
    if (!behind) return;
    const timer = setInterval(() => setShown((at) => nextShown(text, at, writing)), TICK_MS);
    return () => clearInterval(timer);
  }, [behind, text, writing]);

  useEffect(() => {
    if (settled) return;
    onWriting?.(true);
    return () => onWriting?.(false);
  }, [settled, onWriting]);

  useEffect(() => {
    if (behind || writing) return;
    const timer = setTimeout(() => setSettled(true), LAST_WORD_MS);
    return () => clearTimeout(timer);
  }, [behind, writing]);

  return settled ? (
    <Markdown text={text} />
  ) : (
    <Markdown text={mended(text.slice(0, shown))} writing />
  );
}
