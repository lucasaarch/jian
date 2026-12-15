import type { CSSProperties } from 'react';
import echoChamberDark from '../assets/wallpapers/echo-chamber-dark.jpg';
import echoChamberLight from '../assets/wallpapers/echo-chamber-light.jpg';
import eventHorizonDark from '../assets/wallpapers/event-horizon-dark.jpg';
import eventHorizonLight from '../assets/wallpapers/event-horizon-light.jpg';
import glassButterflyDark from '../assets/wallpapers/glass-butterfly-dark.jpg';
import glassButterflyLight from '../assets/wallpapers/glass-butterfly-light.jpg';
import hollowFigureDark from '../assets/wallpapers/hollow-figure-dark.jpg';
import hollowFigureLight from '../assets/wallpapers/hollow-figure-light.jpg';
import jianAtelierDark from '../assets/wallpapers/jian-atelier-dark.jpg';
import jianAtelierLight from '../assets/wallpapers/jian-atelier-light.jpg';
import liquidRealityDark from '../assets/wallpapers/liquid-reality-dark.jpg';
import liquidRealityLight from '../assets/wallpapers/liquid-reality-light.jpg';
import prismBloomDark from '../assets/wallpapers/prism-bloom-dark.jpg';
import prismBloomLight from '../assets/wallpapers/prism-bloom-light.jpg';
import stillPassageDark from '../assets/wallpapers/still-passage-dark.jpg';
import stillPassageLight from '../assets/wallpapers/still-passage-light.jpg';

export const defaultWallpaper = { id: 'none', name: 'No wallpaper' } as const;

const wallpapers = [
  {
    id: 'glass-butterfly',
    name: 'Glass Butterfly',
    light: glassButterflyLight,
    dark: glassButterflyDark,
  },
  {
    id: 'jian-atelier',
    name: 'Jian Atelier',
    light: jianAtelierLight,
    dark: jianAtelierDark,
    position: '24% 27%',
  },
  { id: 'echo-chamber', name: 'Echo Chamber', light: echoChamberLight, dark: echoChamberDark },
  {
    id: 'liquid-reality',
    name: 'Liquid Reality',
    light: liquidRealityLight,
    dark: liquidRealityDark,
  },
  { id: 'prism-bloom', name: 'Prism Bloom', light: prismBloomLight, dark: prismBloomDark },
  { id: 'event-horizon', name: 'Event Horizon', light: eventHorizonLight, dark: eventHorizonDark },
  { id: 'hollow-figure', name: 'Hollow Figure', light: hollowFigureLight, dark: hollowFigureDark },
  { id: 'still-passage', name: 'Still Passage', light: stillPassageLight, dark: stillPassageDark },
] as const;

export type Wallpaper = (typeof wallpapers)[number];
export const wallpaperOptions = [defaultWallpaper, ...wallpapers] as const;
export type WallpaperId = (typeof wallpaperOptions)[number]['id'];

// Carry saved choices over to the closest design in the new collection.
const previousWallpapers = new Map<string, WallpaperId>([
  ['lunar-veil', 'event-horizon'],
  ['carbon-bloom', 'prism-bloom'],
  ['quiet-vault', 'jian-atelier'],
  ['mercury-fold', 'liquid-reality'],
  ['paper-current', 'glass-butterfly'],
  ['jian-emblem', 'echo-chamber'],
  ['jian-seal', 'echo-chamber'],
  ['silver-orbit', 'event-horizon'],
  ['afterimage', 'hollow-figure'],
  ['neon-courier', 'still-passage'],
]);

export function findWallpaperOption(id: unknown) {
  const selected = typeof id === 'string' ? (previousWallpapers.get(id) ?? id) : undefined;
  return wallpaperOptions.find((option) => option.id === selected) ?? defaultWallpaper;
}

export const wallpaperImage =
  'bg-cover [background-image:var(--wallpaper-light)] dark:[background-image:var(--wallpaper-dark)]';

export function wallpaperStyle(wallpaper: Wallpaper): CSSProperties {
  return {
    backgroundPosition: 'position' in wallpaper ? wallpaper.position : '56% 27%',
    '--wallpaper-light': `url("${wallpaper.light}")`,
    '--wallpaper-dark': `url("${wallpaper.dark}")`,
  } as CSSProperties;
}
