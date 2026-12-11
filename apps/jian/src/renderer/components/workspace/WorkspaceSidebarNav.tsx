import {
  BookOpen,
  type LucideIcon,
  RefreshCw,
  Server,
  Settings2,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { CustomizeSection, SettingsSection } from '../../lib/workspace/places';
import { LayoutGridPlus } from '../icons/LayoutGridPlus';
import { SidebarGroup } from '../sidebar/SidebarGroup';
import { SidebarItem } from '../sidebar/SidebarItem';
import { SidebarNav } from '../sidebar/SidebarNav';

interface Link<Section> {
  section: Section;
  label: string;
  icon: LucideIcon;
}

interface Navigation<Section> {
  section: Section;
  onGo: (section: Section) => void;
}

const application: Link<SettingsSection>[] = [
  { section: 'general', label: 'General', icon: Settings2 },
  { section: 'updates', label: 'Updates', icon: RefreshCw },
];
const aiAndTools: Link<SettingsSection>[] = [
  { section: 'defaults', label: 'Defaults', icon: SlidersHorizontal },
  { section: 'providers', label: 'Providers', icon: Sparkles },
];
const connections: Link<SettingsSection>[] = [
  { section: 'machines', label: 'Machines', icon: Server },
];
const customize: Link<CustomizeSection>[] = [
  { section: 'plugins', label: 'Plugins', icon: LayoutGridPlus },
  { section: 'skills', label: 'Skills', icon: BookOpen },
];

function SidebarLinks<Section extends string>({
  links,
  section,
  onGo,
}: Navigation<Section> & { links: Link<Section>[] }) {
  return links.map(({ section: target, label, icon }) => (
    <SidebarItem key={target} icon={icon} current={section === target} onClick={() => onGo(target)}>
      {label}
    </SidebarItem>
  ));
}

export function SettingsNav(navigation: Navigation<SettingsSection>) {
  return (
    <SidebarNav label="Settings">
      <SidebarGroup title="Application">
        <SidebarLinks links={application} {...navigation} />
      </SidebarGroup>
      <SidebarGroup title="AI & Tools" className="mt-4">
        <SidebarLinks links={aiAndTools} {...navigation} />
      </SidebarGroup>
      <SidebarGroup title="Connections" className="mt-4">
        <SidebarLinks links={connections} {...navigation} />
      </SidebarGroup>
    </SidebarNav>
  );
}

export function CustomizeNav(navigation: Navigation<CustomizeSection>) {
  return (
    <SidebarNav label="Customize">
      <SidebarGroup title="Customize">
        <SidebarLinks links={customize} {...navigation} />
      </SidebarGroup>
    </SidebarNav>
  );
}
