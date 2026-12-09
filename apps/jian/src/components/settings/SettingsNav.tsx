import { RefreshCw, Server, Settings2, Sparkles } from 'lucide-react';
import { SidebarGroup } from '../sidebar/SidebarGroup';
import { SidebarItem } from '../sidebar/SidebarItem';

/** The pages of the settings, grouped by what they configure. */
export function SettingsNav({ page, onGo }: { page: string; onGo: (page: string) => void }) {
  return (
    <nav
      aria-label="Settings"
      className="under-toolbar grid flex-1 grid-cols-1 content-start gap-px overflow-y-auto overscroll-none px-2 pb-2 select-none"
    >
      <SidebarGroup title="Application">
        <SidebarItem current={page === 'general'} icon={Settings2} onClick={() => onGo('general')}>
          General
        </SidebarItem>
        <SidebarItem current={page === 'updates'} icon={RefreshCw} onClick={() => onGo('updates')}>
          Updates
        </SidebarItem>
      </SidebarGroup>
      <SidebarGroup title="Workspace" className="mt-4">
        <SidebarItem
          current={page === 'providers'}
          icon={Sparkles}
          onClick={() => onGo('providers')}
        >
          Providers
        </SidebarItem>
        <SidebarItem current={page === 'machines'} icon={Server} onClick={() => onGo('machines')}>
          Machines
        </SidebarItem>
      </SidebarGroup>
    </nav>
  );
}
