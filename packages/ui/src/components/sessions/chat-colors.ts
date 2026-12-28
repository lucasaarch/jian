import type { CSSProperties } from 'react';
import { skins } from '../../lib/bot/colors';
import { decodeBot } from '../../lib/bot/descriptor';

export function chatColors(avatar?: string | null) {
  const bot = decodeBot(avatar);
  if (!bot) return;
  if (bot.color === 'pearl') {
    return {
      '--chat-fill': 'light-dark(#000, #fff)',
      '--chat-ink': 'light-dark(#fff, #000)',
    } as CSSProperties;
  }

  const fill = skins[bot.color];
  if (bot.color === 'rose') {
    return { '--chat-fill': fill, '--chat-ink': 'var(--ink)' } as CSSProperties;
  }
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = Number.parseInt(fill.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  // Black and white give equal contrast at a relative luminance of about 0.179.
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return {
    '--chat-fill': fill,
    '--chat-ink': luminance > 0.179 ? '#000' : '#fff',
  } as CSSProperties;
}
