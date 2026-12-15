import { House, Settings2, Shapes } from 'lucide-react';
import { type ComponentProps, useEffect, useEffectEvent } from 'react';
import type { WorkspaceNavigation } from '../../hooks/workspace/useWorkspaceNavigation';
import { mac } from '../../lib/window/platform';
import { GroupsSidebar } from '../groups/GroupsSidebar';
import { LayoutGridPlus } from '../icons/LayoutGridPlus';
import { RailButton } from '../shell/RailButton';
import { useShell } from '../shell/shellContext';
import { Rail, Sidebar } from '../shell/slots';
import { AgentList } from '../sidebar/AgentList';
import { WorkspacePages } from './WorkspacePages';
import { CustomizeNav, SettingsNav } from './WorkspaceSidebarNav';

export function WorkspaceSidebar({
  agentList,
  navigation,
  newChat,
}: {
  navigation: WorkspaceNavigation;
  agentList: ComponentProps<typeof AgentList>;
  newChat?: () => void;
}) {
  const { place, go } = navigation;
  const { closing } = useShell();
  const view = place.kind === 'settings' || place.kind === 'customize' ? place.kind : 'agents';
  const railItems = [
    {
      icon: House,
      label: 'Agents',
      key: '1',
      current: view === 'agents' && place.kind !== 'artifacts',
      open: () => {
        if (agentList.selected) agentList.onSelect(agentList.selected);
        else go({ kind: 'agents' });
      },
    },
    {
      icon: Shapes,
      label: 'Artifacts',
      key: '2',
      current: place.kind === 'artifacts',
      open: () => go({ kind: 'artifacts' }),
    },
    {
      icon: LayoutGridPlus,
      label: 'Customize',
      key: '3',
      current: place.kind === 'customize',
      open: () => go({ kind: 'customize', section: 'plugins' }),
    },
    {
      icon: Settings2,
      label: 'Settings',
      key: '4',
      alternateKey: ',',
      current: place.kind === 'settings',
      open: () => go({ kind: 'settings', section: 'general' }),
    },
  ];

  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      closing ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.shiftKey ||
      !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
    )
      return;
    const key = event.key.toLowerCase();
    const action =
      key === 'n'
        ? newChat
        : railItems.find((item) => item.key === key || item.alternateKey === key)?.open;
    if (!action || document.querySelector('[role="dialog"][data-open], [role="menu"][data-open]'))
      return;
    event.preventDefault();
    if (!event.repeat) action();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  return (
    <>
      <Rail>
        {railItems.map(({ icon, label, key, alternateKey, current, open }) => {
          const modifier = mac ? 'Meta' : 'Control';
          return (
            <div key={key} className={alternateKey ? 'mt-auto' : undefined}>
              <RailButton
                icon={icon}
                label={label}
                shortcut={`${mac ? '⌘' : 'Ctrl+'}${key}`}
                keyShortcuts={
                  alternateKey
                    ? `${modifier}+${key} ${modifier}+${alternateKey}`
                    : `${modifier}+${key}`
                }
                current={current}
                onClick={open}
              />
            </div>
          );
        })}
      </Rail>
      <Sidebar>
        <WorkspacePages view={view}>
          {place.kind === 'settings' ? (
            <SettingsNav
              section={place.section}
              onGo={(section) => go({ kind: 'settings', section })}
            />
          ) : place.kind === 'customize' ? (
            <CustomizeNav
              section={place.section}
              onGo={(section) => go({ kind: 'customize', section })}
            />
          ) : (
            <AgentList
              {...agentList}
              groups={<GroupsSidebar gateways={agentList.gateways} navigation={navigation} />}
            />
          )}
        </WorkspacePages>
      </Sidebar>
    </>
  );
}
