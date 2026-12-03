import {
  CalendarCheck,
  Code,
  GraduationCap,
  Lightbulb,
  type LucideIcon,
  PenLine,
  Sparkles,
  Telescope,
} from 'lucide-react';
import type { CSSProperties } from 'react';
import { agentRoles } from './creation/agentRoles';

/** What each role is known by: a sign, and a colour by its hue. */
const signs: Record<string, { icon: LucideIcon; hue: number }> = {
  'personal-assistant': { icon: Sparkles, hue: 300 },
  developer: { icon: Code, hue: 250 },
  'research-partner': { icon: Telescope, hue: 195 },
  'creative-partner': { icon: Lightbulb, hue: 70 },
  'writing-partner': { icon: PenLine, hue: 15 },
  'project-planner': { icon: CalendarCheck, hue: 150 },
  'learning-companion': { icon: GraduationCap, hue: 110 },
};

/** What an agent is for, beside its name. Nothing for one with no role this panel knows. */
export function RoleBadge({ role }: { role: string | null }) {
  const known = agentRoles.find(({ id }) => id === role);
  if (!known) return null;
  const { icon: Icon, hue } = signs[known.id] ?? { icon: Sparkles, hue: 260 };

  return (
    <span
      style={{ '--role': hue } as CSSProperties}
      className="inline-flex h-6.5 shrink-0 items-center gap-1.5 rounded-full border border-[oklch(0.62_0.14_var(--role)/0.22)] bg-[oklch(0.62_0.14_var(--role)/0.12)] pr-2.5 pl-2 text-xs font-medium text-[oklch(0.46_0.13_var(--role))] select-none dark:border-[oklch(0.75_0.12_var(--role)/0.2)] dark:bg-[oklch(0.75_0.12_var(--role)/0.13)] dark:text-[oklch(0.83_0.1_var(--role))]"
    >
      <Icon size={13} strokeWidth={2} aria-hidden="true" />
      {known.name}
    </span>
  );
}
