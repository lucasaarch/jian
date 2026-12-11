import type { CSSProperties } from 'react';
import carbonBloomDark from '../assets/wallpapers/carbon-bloom-dark.webp';
import carbonBloomLight from '../assets/wallpapers/carbon-bloom-light.webp';
import hollowFigureDark from '../assets/wallpapers/hollow-figure-dark.webp';
import hollowFigureLight from '../assets/wallpapers/hollow-figure-light.webp';
import jianEmblemDark from '../assets/wallpapers/jian-emblem-dark.webp';
import jianEmblemLight from '../assets/wallpapers/jian-emblem-light.webp';
import lunarVeilDark from '../assets/wallpapers/lunar-veil-dark.webp';
import lunarVeilLight from '../assets/wallpapers/lunar-veil-light.webp';
import mercuryFoldDark from '../assets/wallpapers/mercury-fold-dark.webp';
import mercuryFoldLight from '../assets/wallpapers/mercury-fold-light.webp';
import paperCurrentDark from '../assets/wallpapers/paper-current-dark.webp';
import paperCurrentLight from '../assets/wallpapers/paper-current-light.webp';
import quietVaultDark from '../assets/wallpapers/quiet-vault-dark.webp';
import quietVaultLight from '../assets/wallpapers/quiet-vault-light.webp';
import silverOrbitDark from '../assets/wallpapers/silver-orbit-dark.webp';
import silverOrbitLight from '../assets/wallpapers/silver-orbit-light.webp';

const wallpapers = [
  { id: 'lunar-veil', name: 'Lunar Veil', light: lunarVeilLight, dark: lunarVeilDark },
  { id: 'carbon-bloom', name: 'Carbon Bloom', light: carbonBloomLight, dark: carbonBloomDark },
  { id: 'quiet-vault', name: 'Quiet Vault', light: quietVaultLight, dark: quietVaultDark },
  { id: 'mercury-fold', name: 'Mercury Fold', light: mercuryFoldLight, dark: mercuryFoldDark },
  { id: 'paper-current', name: 'Paper Current', light: paperCurrentLight, dark: paperCurrentDark },
  { id: 'jian-emblem', name: 'Jian Emblem', light: jianEmblemLight, dark: jianEmblemDark },
  { id: 'hollow-figure', name: 'Hollow Figure', light: hollowFigureLight, dark: hollowFigureDark },
  { id: 'silver-orbit', name: 'Silver Orbit', light: silverOrbitLight, dark: silverOrbitDark },
] as const;

export type Wallpaper = (typeof wallpapers)[number];
export const wallpaperOptions = [{ id: 'none', name: 'No wallpaper' }, ...wallpapers] as const;
export type WallpaperId = (typeof wallpaperOptions)[number]['id'];
export const defaultWallpaper = wallpapers[0];

export function findWallpaperOption(id: unknown) {
  return wallpaperOptions.find((option) => option.id === id) ?? defaultWallpaper;
}

export const wallpaperImage =
  'bg-cover bg-[position:56%_27%] [background-image:var(--wallpaper-light)] dark:[background-image:var(--wallpaper-dark)]';

export function wallpaperStyle(wallpaper: Wallpaper): CSSProperties {
  return {
    '--wallpaper-light': `url("${wallpaper.light}")`,
    '--wallpaper-dark': `url("${wallpaper.dark}")`,
  } as CSSProperties;
}
