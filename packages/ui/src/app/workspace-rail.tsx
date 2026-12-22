'use client';

import { AlarmClock, Blocks, House, Shapes } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { HoverTip, iconButton } from '../kit';
import {
  agentPath,
  artifactsPath,
  onArtifacts,
  onPlugins,
  onSchedules,
  pluginsPath,
  schedulesPath,
} from '../lib/navigation';
import { usePathname, useRouter, useSearchParams } from '../platform/navigation';

const pages = [
  { label: 'Artifacts', icon: Shapes, path: artifactsPath, active: onArtifacts },
  { label: 'Schedules', icon: AlarmClock, path: schedulesPath, active: onSchedules },
  { label: 'Plugins', icon: Blocks, path: pluginsPath, active: onPlugins },
];

export const onRailPage = (pathname: string) => pages.some(({ active }) => active(pathname));

export function WorkspaceRail({ profileId }: { profileId?: string | undefined }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const agents = !onRailPage(pathname);
  const lastAgentPlace = useRef<{ profileId: string; href: string } | undefined>(undefined);

  useEffect(() => {
    if (agents && profileId && /^\/agents\/[^/]+\/sessions(?:\/|$)/.test(pathname)) {
      lastAgentPlace.current = { profileId, href: search ? `${pathname}?${search}` : pathname };
    }
  }, [agents, profileId, pathname, search]);

  const items = [
    {
      label: 'Agents',
      icon: House,
      selected: agents,
      open: (id: string) =>
        router.push(
          lastAgentPlace.current?.profileId === id
            ? lastAgentPlace.current.href
            : agentPath(id, 'sessions'),
        ),
    },
    ...pages.map(({ label, icon, path, active }) => ({
      label,
      icon,
      selected: active(pathname),
      open: (id: string) => router.push(path(id)),
    })),
  ];

  return (
    <nav
      aria-label="Workspace"
      className="flex mt-[var(--rail-top,0px)] w-[var(--rail-width,3rem)] shrink-0 flex-col items-center gap-1 border-r border-line bg-sidebar pt-[var(--rail-inset,calc(var(--chrome-top,0px)+0.5rem))]"
    >
      {items.map(({ label, icon: Icon, selected, open }) => (
        <HoverTip key={label} tip={label} side="right">
          <button
            type="button"
            aria-label={label}
            aria-current={selected ? 'page' : undefined}
            disabled={!profileId}
            className={`${iconButton} size-9 rounded-xl aria-[current=page]:bg-glass-press aria-[current=page]:text-ink`}
            onClick={() => profileId && open(profileId)}
          >
            <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </HoverTip>
      ))}
    </nav>
  );
}
