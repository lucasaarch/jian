import type { Bot } from '../../lib/botAvatar';

// Apart from the materials: the studio shows these, and must not bring Three.js with them.

/** A bot's own colours. They are the character's, the same in both themes. */
export const skins: Record<Bot['color'], string> = {
  pearl: '#f6f6fa',
  violet: '#8b6cf6',
  sky: '#4fb3f6',
  mint: '#4fd6a6',
  lime: '#a8d93a',
  lemon: '#ffd43d',
  tangerine: '#ff9238',
  coral: '#ff6457',
  rose: '#ff78b8',
  graphite: '#454a5c',
  red: '#e5363c',
  brown: '#8a5733',
  green: '#35a852',
};

/** What the face is drawn in: black, and white on the one skin too dark for it. */
export const inkOf = (color: Bot['color']) => (color === 'graphite' ? '#ffffff' : '#0c0c10');

export const irises: Record<Bot['iris'], string> = {
  black: '#0c0c10',
  brown: '#7a4522',
  amber: '#d98a12',
  green: '#3f9b3c',
  teal: '#16a3a0',
  blue: '#2f7df0',
  violet: '#7d4fe0',
  pink: '#ef4f9b',
  red: '#d8323c',
  gray: '#7f8797',
};
