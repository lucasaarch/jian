'use client';

import { motion } from 'motion/react';
import { useAppearance } from '../lib/appearance';
import { AgentFace } from './face';

/**
 * How wide a capital of the hero's black serif runs, as a share of its size: a word of n letters
 * is about n times this wide. Rounded up so the longest word keeps a margin either side.
 */
const LETTER = 0.78;
const settle = [0.23, 1, 0.32, 1] as const;

/** The font size that lets the longest word fill the column and no more. */
const sizeFor = (words: string[], maximum = 7.5) => {
  const longest = Math.max(1, ...words.map((word) => [...word].length));
  return `clamp(2.25rem, calc(100cqi / ${(longest * LETTER).toFixed(2)}), ${maximum}rem)`;
};

const heading =
  'max-w-full text-center font-hero font-black uppercase leading-[0.9] tracking-[0.01em] whitespace-pre-line [overflow-wrap:anywhere]';

/**
 * Where a new chat opens: the agent's face and its name, a word to a line. The longest word
 * determines the font size so the whole name fits the column.
 */
export function AgentHero({
  name,
  avatar,
  handoffId,
  variant = 'default',
}: {
  name: string;
  avatar?: string | null;
  variant?: 'default' | 'chat';
  /** Only the first-run hero shares its position across the onboarding and the new chat. */
  handoffId?: string;
}) {
  const { still } = useAppearance();
  const Surface = handoffId ? motion.div : 'div';
  const words = name.trim().split(/\s+/);
  const shared = (part: string) =>
    handoffId
      ? {
          layoutId: `welcome-agent-${handoffId}-${part}`,
          layout: 'position' as const,
          transition: { layout: { duration: still ? 0 : 1.05, ease: settle } },
        }
      : {};

  return (
    <div className="flex w-full flex-col items-center gap-6 [container-type:inline-size]">
      <Surface {...shared('face')}>
        <AgentFace
          name={name}
          avatar={avatar}
          size={variant === 'chat' ? 6 : 5}
          interactive={variant === 'chat'}
        />
      </Surface>
      <Surface {...shared('identity')} className="grid max-w-full justify-items-center gap-3">
        <h2
          className={`${heading} text-ink`}
          style={{ fontSize: sizeFor(words, variant === 'chat' ? 5.5 : undefined) }}
        >
          {words.join('\n')}
        </h2>
      </Surface>
    </div>
  );
}
