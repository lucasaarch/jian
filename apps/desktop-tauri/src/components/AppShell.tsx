import type { AgentSummary } from '@jian/protocol';
import { Settings2 } from 'lucide-react';
import { useEffect, useEffectEvent, useState } from 'react';
import { useNavigation } from '../hooks/useNavigation';
import { useActivity, useLiveThreads, useLooking } from '../hooks/useThreads';
import { mac } from '../lib/platform';
import { Button } from './Button';
import { AgentHome } from './chat/AgentHome';
import { AgentInspector } from './inspector/AgentInspector';
import { AgentPage } from './settings/AgentPage';

import { Settings } from './settings/Settings';
import { HistoryButtons } from './shell/HistoryButtons';
import { Shell } from './shell/Shell';
import { Slide } from './shell/Slide';
import { Inspector, Sidebar, ToolbarItem } from './shell/slots';
import { AgentList } from './sidebar/AgentList';

export function AppShell({
  gatewayUrl,
  agents,
  initialPlace,
  entering = false,
  onCreateAgent,
}: {
  gatewayUrl: string;
  agents: AgentSummary[];
  /** Where it opens: an agent, or one of the places that has. */
  initialPlace?: string;
  /** Whether it opens around an agent that just arrived, and not on a plain start. */
  entering?: boolean;
  /** Making an agent takes the whole window. It is told where to come back to. */
  onCreateAgent: (place: string) => void;
}) {
  useLiveThreads(gatewayUrl);
  const navigation = useNavigation<string>(initialPlace ?? agents[0]?.id ?? '');
  // An agent is its home, and with something after it one of its conversations or its settings.
  const [place, part] = navigation.place.split('/');
  const settingsOpen = place === 'settings';
  const create = () => onCreateAgent(navigation.place);
  const found = agents.find(({ id }) => id === place);
  const selected = found ?? agents[0];
  // Of an agent that is not there any more, what came after it is of no other.
  const configuring = found !== undefined && part === 'settings';
  const openThreadId = found && !configuring ? part : undefined;
  const openThread = (id: string) => navigation.go(`${selected?.id}/${id}`);
  const open = useActivity(gatewayUrl)?.threads.find(({ id }) => id === openThreadId);
  const looking = !settingsOpen && !configuring;
  useLooking(gatewayUrl, looking ? selected?.id : undefined, openThreadId);

  // Where Back leads, however many pages of the settings were seen.
  const [before, setBefore] = useState(navigation.place);
  if (!settingsOpen && before !== navigation.place) setBefore(navigation.place);
  // Until the settings were opened nothing comes in from a side: the app opens as it does.
  const [wasOpen, setWasOpen] = useState(settingsOpen);
  const [moves, setMoves] = useState(false);
  if (wasOpen !== settingsOpen) {
    setWasOpen(settingsOpen);
    setMoves(true);
  }
  const openSettings = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.key !== ',' || !(mac ? event.metaKey : event.ctrlKey))
      return;
    event.preventDefault();
    navigation.go('settings/general');
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => openSettings(event);
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);

  const title = !selected
    ? ''
    : configuring
      ? `${selected.name} › Settings`
      : openThreadId
        ? `${selected.name} › ${open?.title || 'Untitled'}`
        : selected.name;

  return (
    <Shell entering={entering}>
      <ToolbarItem placement="navigation">
        <HistoryButtons navigation={navigation} />
      </ToolbarItem>
      {settingsOpen ? (
        <Settings
          gatewayUrl={gatewayUrl}
          page={part ?? 'general'}
          moves={moves}
          onGo={(page) => navigation.go(`settings/${page}`)}
          onBack={() => navigation.go(before)}
        />
      ) : (
        <>
          <Sidebar>
            <Slide from={moves ? 'left' : null}>
              <AgentList
                gatewayUrl={gatewayUrl}
                agents={agents}
                selectedId={selected?.id}
                openThreadId={openThreadId}
                configuring={configuring}
                onSelect={(id, threadId) => navigation.go(threadId ? `${id}/${threadId}` : id)}
                onConfigure={(id) => navigation.go(`${id}/settings`)}
                onCreate={create}
              />
              <div className="p-2">
                <button
                  type="button"
                  title={mac ? 'Settings (⌘,)' : 'Settings (Ctrl+,)'}
                  onClick={() => navigation.go('settings/general')}
                  className="flex h-10 w-full items-center gap-2.5 rounded-xl px-2 text-sm text-muted transition-colors select-none hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                >
                  <span className="grid w-7 shrink-0 place-items-center">
                    <Settings2 size={16} strokeWidth={1.75} aria-hidden="true" />
                  </span>
                  Settings
                </button>
              </div>
            </Slide>
          </Sidebar>
          <ToolbarItem placement="principal">
            <span className="pointer-events-none truncate text-[13px] text-muted">{title}</span>
          </ToolbarItem>
          {selected && !configuring ? (
            <Inspector>
              <AgentInspector
                key={selected.id}
                gatewayUrl={gatewayUrl}
                agent={selected}
                threadId={openThreadId}
                onOpenThread={openThread}
              />
            </Inspector>
          ) : null}
          <Slide from={moves ? 'left' : null}>
            {!selected ? (
              <div className="grid flex-1 place-items-center p-6">
                <div className="grid justify-items-center gap-4 text-center">
                  <p className="text-sm text-muted">There is nobody here.</p>
                  <Button type="button" onClick={create}>
                    Make an agent
                  </Button>
                </div>
              </div>
            ) : configuring ? (
              <AgentPage
                key={selected.id}
                gatewayUrl={gatewayUrl}
                agent={selected}
                onArchived={() =>
                  navigation.go(agents.find(({ id }) => id !== selected.id)?.id ?? '')
                }
              />
            ) : (
              <AgentHome
                gatewayUrl={gatewayUrl}
                agent={selected}
                threadId={openThreadId}
                // Come back to, it has arrived already.
                entering={entering && !moves}
                onOpenThread={openThread}
              />
            )}
          </Slide>
        </>
      )}
    </Shell>
  );
}
