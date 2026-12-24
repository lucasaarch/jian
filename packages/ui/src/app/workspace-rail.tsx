'use client';

import { Blocks, House, Settings, Shapes } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { HoverTip, iconButton } from '../kit';
import { agentPath, artifactsPath, onArtifacts, onPlugins } from '../lib/navigation';
import { usePathname, useRouter, useSearchParams } from '../platform/navigation';

const pages = [
  { label: 'Artifacts', icon: Shapes, path: () => artifactsPath(), active: onArtifacts },
  { label: 'Plugins', icon: Blocks, path: () => '/plugins', active: onPlugins },
];

export const onRailPage = (pathname: string) => pages.some(({ active }) => active(pathname));

export function WorkspaceRail({
  profileId,
  footer,
  settingsOpen = false,
  onSettings,
  onLeaveSettings,
}: {
  profileId?: string | undefined;
  footer?: ReactNode;
  settingsOpen?: boolean;
  onSettings?: () => void;
  onLeaveSettings?: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const agents = !onRailPage(pathname) && !settingsOpen;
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
      open: (id: string) => {
        onLeaveSettings?.();
        router.push(
          lastAgentPlace.current?.profileId === id
            ? lastAgentPlace.current.href
            : agentPath(id, 'sessions'),
        );
      },
    },
    ...pages.map(({ label, icon, path, active }) => ({
      label,
      icon,
      selected: active(pathname),
      open: () => {
        onLeaveSettings?.();
        router.push(path());
      },
    })),
  ];

  return (
    <nav
      data-workspace-rail
      aria-label="Workspace"
      className="relative z-[26] flex w-[var(--rail-width,3rem)] shrink-0 flex-col items-center bg-sidebar pt-[var(--rail-inset,calc(var(--chrome-top,0px)+0.5rem))] after:absolute after:top-[var(--rail-top,0px)] after:right-0 after:bottom-0 after:w-px after:bg-line after:content-['']"
    >
      <div className="flex flex-col items-center gap-2">
        {items.map(({ label, icon: Icon, selected, open }) => (
          <HoverTip key={label} tip={label} side="right">
            <button
              type="button"
              aria-label={label}
              aria-current={selected ? 'page' : undefined}
              className={`${iconButton} size-8 rounded-xl aria-[current=page]:bg-glass-press aria-[current=page]:text-ink`}
              onClick={() =>
                !profileId && label === 'Agents' ? router.push('/') : open(profileId ?? '')
              }
            >
              <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </HoverTip>
        ))}
      </div>
      {(footer || onSettings) && (
        <div className="mt-auto flex flex-col items-center gap-2 pb-2">
          {footer}
          {onSettings && (
            <HoverTip tip="Settings" side="right">
              <button
                type="button"
                aria-label="Settings"
                aria-current={settingsOpen ? 'page' : undefined}
                className={`${iconButton} size-8 rounded-xl aria-[current=page]:bg-glass-press aria-[current=page]:text-ink`}
                onClick={onSettings}
              >
                <Settings size={18} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </HoverTip>
          )}
        </div>
      )}
    </nav>
  );
}
