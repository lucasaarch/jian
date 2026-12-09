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
  Shapes,
  ShieldCheck,
  Workflow,
} from 'lucide-react';
import { useState } from 'react';
import { officialPluginLogos } from './officialPluginLogos';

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
  const [failedIcon, setFailedIcon] = useState<string>();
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
  const logo = officialPluginLogos.get(id);
  const fullBleed = logo?.fullBleed === true;
  const CategoryIcon = categoryIcon(category ?? undefined);
  const tileClass = compact
    ? `size-4 ${fullBleed ? 'overflow-hidden rounded-sm' : ''}`
    : large
      ? `size-12 rounded-2xl border border-glass-edge ${opaque ? 'bg-surface' : 'bg-ink/5'} text-ink ${fullBleed ? 'overflow-hidden' : ''}`
      : fullBleed
        ? 'size-8 overflow-hidden rounded-lg border border-glass-edge bg-ink/5 text-ink'
        : opaque
          ? 'size-7 rounded-lg border border-glass-edge bg-surface text-ink'
          : 'size-8 rounded-lg border border-glass-edge bg-ink/5 text-ink';
  return (
    <span aria-hidden="true" className={`flex shrink-0 items-center justify-center ${tileClass}`}>
      {icon && icon !== failedIcon ? (
        <img
          src={icon}
          alt=""
          referrerPolicy="no-referrer"
          className={compact ? 'size-3 object-contain' : 'size-5 object-contain'}
          onError={() => setFailedIcon(icon)}
        />
      ) : logo?.monochrome ? (
        <span
          className="bg-current"
          style={{
            width: size,
            height: size,
            mask: `url("${logo.src}") center / contain no-repeat`,
          }}
        />
      ) : logo ? (
        <img
          src={logo.src}
          width={size}
          height={size}
          alt=""
          className={`${fullBleed ? 'size-full object-cover' : 'object-contain'} ${logo.invertOnDark ? 'dark:invert' : ''}`}
        />
      ) : (
        <CategoryIcon size={size} strokeWidth={1.75} />
      )}
    </span>
  );
}
