import {
  BookOpen,
  BriefcaseBusiness,
  Calculator,
  ChartNoAxesCombined,
  Code2,
  Database,
  FileText,
  FlaskConical,
  Layers,
  type LucideIcon,
  MapPin,
  Megaphone,
  MessageCircle,
  Palette,
  Rocket,
  Search,
  Server,
  Shapes,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import { useState } from 'react';

const categoryIcons: Record<string, LucideIcon> = {
  accessibility: ShieldCheck,
  analytics: ChartNoAxesCombined,
  automation: Workflow,
  business: BriefcaseBusiness,
  communication: MessageCircle,
  database: Database,
  deployment: Rocket,
  design: Palette,
  'developer tools': Code2,
  development: Code2,
  documentation: FileText,
  education: BookOpen,
  finance: ChartNoAxesCombined,
  learning: BookOpen,
  location: MapPin,
  math: Calculator,
  marketing: Megaphone,
  productivity: Layers,
  'project management': Workflow,
  research: Search,
  security: ShieldCheck,
  testing: FlaskConical,
};

const categoryIcon = (category?: string) => {
  const key = category?.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  return key ? (categoryIcons[key] ?? Shapes) : Layers;
};

/** The GitHub mark, from Simple Icons (CC0, simpleicons.org). */
const GITHUB =
  'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12';

/** The Linear mark, from Simple Icons (CC0, simpleicons.org). */
const LINEAR =
  'M2.886 4.18A11.98 11.98 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556q-.787.496-1.65.866L.951 7.277q.371-.863.866-1.65ZM.322 9.163l14.515 14.515q-1.066.26-2.195.322L0 11.358a12 12 0 0 1 .322-2.195m-.17 4.862l9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z';

/** A plugin's mark, in the tile the listing and its dialog share. `mcp` is an MCP server's. */
export function PluginMark({
  id,
  size = 18,
  compact = false,
  large = false,
  iconUrl,
  category,
  opaque = false,
}: {
  id: string;
  size?: number;
  /** A bare mark that fits in a navigation row beside the other page icons. */
  compact?: boolean;
  /** A larger tile for a plugin's detail page. */
  large?: boolean;
  /** A public marketplace icon hosted on GitHub's raw content domain. */
  iconUrl?: string | null;
  /** Used when a marketplace entry has no image icon. */
  category?: string | null;
  /** Gives this tile a solid background when it overlaps another mark. */
  opaque?: boolean;
}) {
  const [iconFailed, setIconFailed] = useState(false);
  const icon = (() => {
    if (!iconUrl) return null;
    try {
      const url = new URL(iconUrl);
      return url.protocol === 'https:' && url.hostname === 'raw.githubusercontent.com'
        ? url.href
        : null;
    } catch {
      return null;
    }
  })();
  const CategoryIcon = categoryIcon(category ?? undefined);
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center ${compact ? 'size-4' : large ? `size-12 rounded-2xl border border-glass-edge ${opaque ? 'bg-surface' : 'bg-ink/5'} text-ink` : opaque ? 'size-7 rounded-lg border border-glass-edge bg-surface text-ink' : 'size-8 rounded-lg border border-glass-edge bg-ink/5 text-ink'}`}
    >
      {icon && !iconFailed ? (
        <img
          src={icon}
          alt=""
          referrerPolicy="no-referrer"
          className={compact ? 'size-3 object-contain' : 'size-5 object-contain'}
          onError={() => setIconFailed(true)}
        />
      ) : id === 'github' ? (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
          <path d={GITHUB} />
        </svg>
      ) : id === 'linear' ? (
        <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
          <path d={LINEAR} />
        </svg>
      ) : id === 'mcp' ? (
        <Server size={size} strokeWidth={1.75} />
      ) : category ? (
        <CategoryIcon size={size} strokeWidth={1.75} />
      ) : (
        <Layers size={size} strokeWidth={1.75} />
      )}
    </span>
  );
}
