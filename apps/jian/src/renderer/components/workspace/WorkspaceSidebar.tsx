import { House, Settings2, Shapes } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { WorkspaceNavigation } from '../../hooks/workspace/useWorkspaceNavigation';
import { mac } from '../../lib/window/platform';
import { LayoutGridPlus } from '../icons/LayoutGridPlus';
import { RailButton } from '../shell/RailButton';
import { Rail, Sidebar } from '../shell/slots';
import { AgentList } from '../sidebar/AgentList';
import { WorkspacePages } from './WorkspacePages';
import { CustomizeNav, SettingsNav } from './WorkspaceSidebarNav';

export function WorkspaceSidebar({
  navigation: { place, go },
  agentList,
}: {
  navigation: WorkspaceNavigation;
  agentList: ComponentProps<typeof AgentList>;
}) {
  const view = place.kind === 'settings' || place.kind === 'customize' ? place.kind : 'agents';

  return (
    <>
      <Rail>
        <RailButton
          icon={House}
          label="Agents"
          current={view === 'agents' && place.kind !== 'artifacts'}
          onClick={() => {
            if (agentList.selected) agentList.onSelect(agentList.selected);
            else go({ kind: 'agents' });
          }}
        />
        <RailButton
          icon={Shapes}
          label="Artifacts"
          current={place.kind === 'artifacts'}
          onClick={() => go({ kind: 'artifacts' })}
        />
        <RailButton
          icon={LayoutGridPlus}
          label="Customize"
          current={place.kind === 'customize'}
          onClick={() => go({ kind: 'customize', section: 'plugins' })}
        />
        <div className="mt-auto">
          <RailButton
            icon={Settings2}
            label="Settings"
            shortcut={mac ? '⌘,' : 'Ctrl+,'}
            current={place.kind === 'settings'}
            onClick={() => go({ kind: 'settings', section: 'general' })}
          />
        </div>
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
            <AgentList {...agentList} />
          )}
        </WorkspacePages>
      </Sidebar>
    </>
  );
}
