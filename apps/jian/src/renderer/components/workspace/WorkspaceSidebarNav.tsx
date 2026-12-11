import { useState } from 'react';
import { matchesQuery } from '../../lib/search';
import type { CustomizeSection, SettingsSection } from '../../lib/workspace/places';
import { SidebarGroup } from '../sidebar/SidebarGroup';
import { SidebarItem } from '../sidebar/SidebarItem';
import { SidebarNav } from '../sidebar/SidebarNav';
import { SearchField } from '../ui/SearchField';
import { customizeLinks, settingsGroups, type WorkspaceLink } from './sidebar-pages';

interface Navigation<Section> {
  section: Section;
  onGo: (section: Section) => void;
}

function SidebarLinks<Section extends string>({
  links,
  section,
  onGo,
}: Navigation<Section> & { links: WorkspaceLink<Section>[] }) {
  return links.map(({ section: target, label, icon }) => (
    <SidebarItem key={target} icon={icon} current={section === target} onClick={() => onGo(target)}>
      {label}
    </SidebarItem>
  ));
}

export function SettingsNav(navigation: Navigation<SettingsSection>) {
  const [query, setQuery] = useState('');
  const groups = settingsGroups
    .map(({ title, links }) => ({
      title,
      links: links.filter(({ label, keywords }) =>
        matchesQuery(`${title} ${label} ${keywords ?? ''}`, query),
      ),
    }))
    .filter(({ links }) => links.length > 0);

  return (
    <SidebarNav label="Settings">
      <div className="pt-1 pb-2">
        <SearchField label="Search settings" value={query} onChange={setQuery} />
      </div>
      {groups.map(({ title, links }, index) => (
        <SidebarGroup key={title} title={title} className={index > 0 ? 'mt-2.5' : ''}>
          <SidebarLinks links={links} {...navigation} />
        </SidebarGroup>
      ))}
      {groups.length === 0 ? (
        <p role="status" className="px-2.5 py-2 text-sm text-muted">
          No settings found.
        </p>
      ) : null}
    </SidebarNav>
  );
}

export function CustomizeNav(navigation: Navigation<CustomizeSection>) {
  return (
    <SidebarNav label="Customize">
      <SidebarGroup title="Customize">
        <SidebarLinks links={customizeLinks} {...navigation} />
      </SidebarGroup>
    </SidebarNav>
  );
}
