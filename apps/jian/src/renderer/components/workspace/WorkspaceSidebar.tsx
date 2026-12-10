import { BookOpen, House, RefreshCw, Server, Settings2, Shapes, Sparkles } from 'lucide-react';
import type { ComponentProps } from 'react';
import type { WorkspaceNavigation } from '../../hooks/useWorkspaceNavigation';
import { mac } from '../../lib/platform';
import type { CustomizeSection, SettingsSection } from '../../lib/workspace-places';
import { LayoutGridPlus } from '../LayoutGridPlus';
import { RailButton } from '../shell/RailButton';
import { Rail, Sidebar } from '../shell/slots';
import { AgentList } from '../sidebar/AgentList';
import { SidebarGroup } from '../sidebar/SidebarGroup';
import { SidebarItem } from '../sidebar/SidebarItem';
import { WorkspacePages } from './WorkspacePages';

const navClass =
  'under-toolbar grid flex-1 grid-cols-1 content-start gap-px overflow-y-auto overscroll-none px-2 pb-2 select-none';

function SettingsNav({
  section,
  onGo,
}: {
  section: SettingsSection;
  onGo: (section: SettingsSection) => void;
}) {
  return (
    <nav aria-label="Settings" className={navClass}>
      <SidebarGroup title="Application">
        <SidebarItem
          icon={Settings2}
          current={section === 'general'}
          onClick={() => onGo('general')}
        >
          General
        </SidebarItem>
        <SidebarItem
          icon={RefreshCw}
          current={section === 'updates'}
          onClick={() => onGo('updates')}
        >
          Updates
        </SidebarItem>
      </SidebarGroup>
      <SidebarGroup title="Workspace" className="mt-4">
        <SidebarItem
          icon={Sparkles}
          current={section === 'providers'}
          onClick={() => onGo('providers')}
        >
          Providers
        </SidebarItem>
        <SidebarItem
          icon={Server}
          current={section === 'machines'}
          onClick={() => onGo('machines')}
        >
          Machines
        </SidebarItem>
      </SidebarGroup>
    </nav>
  );
}

function CustomizeNav({
  section,
  onGo,
}: {
  section: CustomizeSection;
  onGo: (section: CustomizeSection) => void;
}) {
  return (
    <nav aria-label="Customize" className={navClass}>
      <SidebarGroup title="Customize">
        <SidebarItem
          icon={LayoutGridPlus}
          current={section === 'plugins'}
          onClick={() => onGo('plugins')}
        >
          Plugins
        </SidebarItem>
        <SidebarItem icon={BookOpen} current={section === 'skills'} onClick={() => onGo('skills')}>
          Skills
        </SidebarItem>
      </SidebarGroup>
    </nav>
  );
}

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
