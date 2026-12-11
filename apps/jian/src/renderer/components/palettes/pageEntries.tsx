import { FolderOpen, House } from 'lucide-react';
import type { WorkspacePlace } from '../../lib/workspace/places';
import type { PaletteEntry } from '../ui/Palette';
import { customizeLinks, settingsGroups } from '../workspace/sidebar-pages';

export function pageEntries(go: (place: WorkspacePlace) => void): PaletteEntry[] {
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
