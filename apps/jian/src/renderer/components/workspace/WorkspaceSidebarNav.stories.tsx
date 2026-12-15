import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, userEvent, within } from 'storybook/test';
import type { SettingsSection } from '../../lib/workspace/places';
import { useShellStore } from '../../stores/shellStore';
import { Shell } from '../shell/Shell';
import { Sidebar } from '../shell/slots';
import { SettingsNav } from './WorkspaceSidebarNav';

function SettingsFrame() {
  const [section, setSection] = useState<SettingsSection>('general');
  return (
    <div className="h-dvh">
      <Shell contentVeil={false}>
        <Sidebar>
          <SettingsNav section={section} onGo={setSection} />
        </Sidebar>
        <p className="p-5">{section}</p>
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Components/Settings Sidebar',
  component: SettingsFrame,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    const { sidebarOpen, sidebarWidth } = useShellStore.getState();
    useShellStore.setState({ sidebarOpen: true, sidebarWidth: null });
    return () => useShellStore.setState({ sidebarOpen, sidebarWidth });
  },
} satisfies Meta<typeof SettingsFrame>;

export default meta;

export const Search: StoryObj<typeof meta> = {
  play: async ({ canvas }) => {
    const nav = within(await canvas.findByRole('navigation', { name: 'Settings' }));
    const content = canvas.getByRole('region', { name: 'Content' });
    const search = nav.getByRole('searchbox', { name: 'Search settings' });
    await userEvent.type(search, 'Bráve');
    await expect(nav.getByRole('button', { name: 'Providers' })).toBeVisible();
    await expect(nav.queryByRole('region', { name: 'Connections' })).not.toBeInTheDocument();
    await userEvent.click(nav.getByRole('button', { name: 'Providers' }));
    await expect(
      within(canvas.getByRole('region', { name: 'Content' })).getByText('providers'),
    ).toBeVisible();

    await userEvent.clear(search);
    await userEvent.type(search, 'theme');
    await userEvent.click(nav.getByRole('button', { name: 'Appearance' }));
    await expect(within(content).getByText('appearance')).toBeVisible();
    await userEvent.clear(search);
    await userEvent.type(search, 'unmatched');
    await expect(nav.queryAllByRole('region')).toHaveLength(0);
    await userEvent.keyboard('{Escape}');
    await expect(search).toHaveValue('');
    await expect(nav.getByRole('button', { name: 'Machines' })).toBeVisible();
  },
};

export const Dark: StoryObj<typeof meta> = {
  globals: { theme: 'dark' },
  tags: ['!test'],
};
