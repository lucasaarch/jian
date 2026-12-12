import {
  BookOpen,
  type LucideIcon,
  Palette,
  Server,
  Settings2,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { CustomizeSection, SettingsSection } from '../../lib/workspace/places';
import { LayoutGridPlus } from '../icons/LayoutGridPlus';

export interface WorkspaceLink<Section> {
  section: Section;
  label: string;
  icon: LucideIcon;
  keywords?: string;
}

export const settingsGroups: { title: string; links: WorkspaceLink<SettingsSection>[] }[] = [
  {
    title: 'Application',
    links: [
      {
        section: 'general',
        label: 'General',
        icon: Settings2,
        keywords: 'startup open at login restore last conversation notifications updates version',
      },
      {
        section: 'appearance',
        label: 'Appearance',
        icon: Palette,
        keywords: 'theme light dark system wallpaper background',
      },
    ],
  },
  {
    title: 'AI & Tools',
    links: [
      {
        section: 'defaults',
        label: 'Defaults',
        icon: SlidersHorizontal,
        keywords:
          'default conversation model web search image generation audio speech transcription voice',
      },
      {
        section: 'providers',
        label: 'Providers',
        icon: Sparkles,
        keywords:
          'accounts API keys OpenAI Gemini xAI OpenRouter Anthropic Groq Tavily Brave Replicate web search image generation',
      },
    ],
  },
  {
    title: 'Connections',
    links: [
      {
        section: 'machines',
        label: 'Machines',
        icon: Server,
        keywords: 'gateway local self-hosted remote cloud',
      },
    ],
  },
];
export const customizeLinks: WorkspaceLink<CustomizeSection>[] = [
  { section: 'plugins', label: 'Plugins', icon: LayoutGridPlus },
  { section: 'skills', label: 'Skills', icon: BookOpen },
];
