import {
  BookOpen,
  Brain,
  CalendarClock,
  ContactRound,
  FolderOpen,
  House,
  MessagesSquare,
  SlidersHorizontal,
  UsersRound,
} from 'lucide-react';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import type { AgentSection, WorkspacePlace } from '../../lib/workspace/places';
import type { PaletteEntry } from '../ui/Palette';
import { customizeLinks, settingsGroups } from '../workspace/sidebar-pages';

const agentPages = [
  { section: 'memories', title: 'Memories', icon: Brain },
  { section: 'skills', title: 'Agent skills', icon: BookOpen },
  { section: 'defaults', title: 'Agent defaults', icon: SlidersHorizontal },
  { section: 'channels', title: 'Channels', icon: MessagesSquare },
  { section: 'contacts', title: 'Contacts', icon: ContactRound },
  { section: 'schedules', title: 'Schedules', icon: CalendarClock },
] as const satisfies readonly { section: AgentSection; title: string; icon: typeof Brain }[];

export function pageEntries(
  go: (place: WorkspacePlace) => void,
  agent?: WorkspaceAgent,
): PaletteEntry[] {
  return [
    {
      id: 'home',
      title: 'Agents',
      group: 'Pages',
      icon: <House size={15} aria-hidden="true" />,
      run: () => go({ kind: 'agents' }),
    },
    {
      id: 'artifacts',
      title: 'Artifacts',
      group: 'Pages',
      icon: <FolderOpen size={15} aria-hidden="true" />,
      run: () => go({ kind: 'artifacts' }),
    },
    {
      id: 'groups',
      title: 'Groups',
      group: 'Pages',
      icon: <UsersRound size={15} aria-hidden="true" />,
      run: () => go({ kind: 'groups', gatewayId: agent?.gatewayId }),
    },
    ...(agent
      ? agentPages.map(({ section, title, icon: Icon }) => ({
          id: `agent-page:${section}`,
          title,
          detail: agent.name,
          group: 'Pages',
          icon: <Icon size={15} aria-hidden="true" />,
          run: () =>
            go({
              kind: 'agent-page' as const,
              gatewayId: agent.gatewayId,
              agentId: agent.id,
              section,
            }),
        }))
      : []),
    ...customizeLinks.map(({ section, label, icon: Icon }) => ({
      id: `customize:${section}`,
      title: label,
      group: 'Pages',
      icon: <Icon size={15} aria-hidden="true" />,
      run: () => go({ kind: 'customize', section }),
    })),
    ...settingsGroups.flatMap(({ links }) =>
      links.map(({ section, label, icon: Icon, keywords }) => ({
        id: `settings:${section}`,
        title: label,
        detail: 'Settings',
        keywords,
        group: 'Pages',
        icon: <Icon size={15} aria-hidden="true" />,
        run: () => go({ kind: 'settings', section }),
      })),
    ),
  ];
}
