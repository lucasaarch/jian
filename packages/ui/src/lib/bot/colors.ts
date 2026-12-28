import { botColors, botInk } from '@jian/contracts';
import type { Bot } from './descriptor';

export const skins: Record<Bot['color'], string> = botColors;
export const inkOf = botInk;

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
