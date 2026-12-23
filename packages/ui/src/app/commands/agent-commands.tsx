'use client';

import {
  AlarmClock,
  Blocks,
  Brain,
  Compass,
  ContactRound,
  Globe,
  MessagesSquare,
  Plus,
  Search,
  Shapes,
  Sparkles,
  SquarePen,
  UserCog,
  UserPlus,
} from 'lucide-react';
import { useMemo } from 'react';
import {
  openBrowserTab,
  showBrowser,
  useBrowserOffer,
} from '../../components/sessions/inspector-host';
import { AgentFace } from '../../kit/face';
import type { Profile } from '../../lib/api';
import { agentItemsPath, agentPath, artifactsPath, newChatPath } from '../../lib/navigation';
import { useAgentOverlay } from '../../lib/stores/agent-overlay';
import { useOnboarding } from '../../lib/stores/onboarding';
import { useRouter } from '../../platform/navigation';
import { searchChats } from '../sidebar-bar';
import { type AppCommand, useCommands } from './registry';

/**
 * What can be done with the agents of the gateway open: the open agent's places, a new chat
 * with it, another agent to switch to, one to create. `current` is undefined while no agent is
 * open — an empty gateway — and only creating one or meeting Jian again is offered then; none of
 * this is offered while the onboarding is already up.
 */
export function useAgentCommands({
  profiles,
  current,
  createAgent,
}: {
  profiles: Profile[] | undefined;
  current: Profile | undefined;
  createAgent: () => void;
}): void {
  const router = useRouter();
  const browser = useBrowserOffer();
  const commands = useMemo<AppCommand[]>(() => {
    if (!profiles) return [];
    const create: AppCommand = {
      id: 'create-agent',
      group: 'Agent',
      title: 'Create an agent',
      keywords: ['new', 'agent', 'add', 'profile'],
      icon: <UserPlus size={15} />,
      run: createAgent,
    };
    const onboarding: AppCommand = {
      id: 'show-onboarding',
      group: 'App',
      title: 'Show onboarding',
      keywords: ['welcome', 'introduction', 'setup', 'start', 'tour'],
      icon: <Compass size={15} />,
      run: () => useOnboarding.getState().show(),
    };

    const place = (path: string) => () => router.push(path);
    const globalPages: AppCommand[] = [
      {
        id: 'artifacts',
        group: 'App',
        title: 'Artifacts',
        detail: 'All gateways',
        keywords: [
          'artifact',
          'page',
          'document',
          'deck',
          'slides',
          'diagram',
          'spreadsheet',
          'made',
        ],
        icon: <Shapes size={15} />,
        run: place(artifactsPath()),
      },
      {
        id: 'plugins',
        group: 'App',
        title: 'Plugins',
        detail: 'All gateways',
        keywords: [
          'connector',
          'app',
          'mcp',
          'server',
          'tools',
          'github',
          'x',
          'twitter',
          'aws',
          'account',
          'connect',
          'integrations',
        ],
        icon: <Blocks size={15} />,
        run: place('/plugins'),
      },
    ];
    if (!current) return [create, onboarding, ...globalPages];
    const id = current.id;
    return [
      {
        id: 'new-chat',
        group: 'Chats',
        title: 'New chat',
        keywords: ['conversation', 'start', 'compose'],
        icon: <SquarePen size={15} />,
        keys: { key: 'n' },
        run: place(newChatPath(id)),
      },
      {
        id: 'search-chats',
        group: 'Chats',
        title: 'Search chats',
        keywords: ['find', 'conversation', 'go to'],
        icon: <Search size={15} />,
        keys: { key: 'k' },
        run: searchChats,
      },
      ...(browser.offered
        ? [
            {
              id: 'open-browser',
              group: 'Inspector' as const,
              title: 'Open browser',
              keywords: ['web', 'page', 'site', 'url', 'jian browser', 'inspector'],
              icon: <Globe size={15} />,
              run: () => void showBrowser(),
            },
          ]
        : []),
      ...(browser.offered && browser.open
        ? [
            {
              id: 'new-browser-tab',
              group: 'Inspector' as const,
              title: 'New browser tab',
              keywords: ['web', 'page', 'site', 'url', 'jian browser', 'inspector'],
              icon: <Plus size={15} />,
              run: () => void openBrowserTab(),
            },
          ]
        : []),
      {
        id: 'schedules',
        group: 'Agent',
        keys: { key: 's', shift: true, alt: true },
        title: 'Schedules',
        detail: current.name,
        keywords: ['schedule', 'reminder', 'recurring', 'cron', 'later'],
        icon: <AlarmClock size={15} />,
        run: place(agentItemsPath(current.id, 'schedules')),
      },
      ...globalPages,
      {
        id: 'skills',
        group: 'Agent',
        keys: { key: 'k', shift: true, alt: true },
        title: 'Skills',
        detail: current.name,
        keywords: ['agent', 'skill', 'abilities', 'plugins', 'library', 'import'],
        icon: <Sparkles size={15} />,
        run: place(agentItemsPath(current.id, 'skills')),
      },
      {
        id: 'memories',
        group: 'Agent',
        keys: { key: 'm', shift: true, alt: true },
        title: 'Memories',
        detail: current.name,
        keywords: ['agent', 'memory', 'remember', 'facts'],
        icon: <Brain size={15} />,
        run: place(agentItemsPath(current.id, 'memories')),
      },
      {
        id: 'channels',
        group: 'Agent',
        keys: { key: 'c', shift: true, alt: true },
        title: 'Channels',
        detail: current.name,
        keywords: ['agent', 'whatsapp', 'telegram', 'email', 'api', 'connect'],
        icon: <MessagesSquare size={15} />,
        run: place(agentItemsPath(current.id, 'channels')),
      },
      {
        id: 'contacts',
        group: 'Agent',
        title: 'Contacts',
        detail: current.name,
        keywords: ['agent', 'people', 'groups', 'approve', 'block'],
        icon: <ContactRound size={15} />,
        run: place(agentItemsPath(current.id, 'contacts')),
      },
      {
        id: 'agent-settings',
        group: 'Agent',
        keys: { key: 'a', shift: true, alt: true },
        title: 'Edit agent',
        detail: current.name,
        keywords: ['identity', 'name', 'instructions', 'reset', 'delete', 'agent'],
        icon: <UserCog size={15} />,
        run: () => useAgentOverlay.getState().openEditor(current.id),
      },
      ...profiles
        .filter((profile) => profile.id !== id)
        .map<AppCommand>((profile) => ({
          id: `switch-agent-${profile.id}`,
          group: 'Agent',
          title: `Switch to ${profile.name}`,
          keywords: ['agent', 'change', 'open'],
          icon: <AgentFace name={profile.name} avatar={profile.avatar} size={1} />,
          run: place(agentPath(profile.id, 'sessions')),
        })),
      create,
      onboarding,
    ];
  }, [profiles, current, createAgent, router, browser.offered, browser.open]);
  useCommands('agent', commands);
}
