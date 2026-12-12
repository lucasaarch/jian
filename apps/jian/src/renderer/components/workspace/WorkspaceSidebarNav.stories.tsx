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
    const sidebar = canvas.getByRole('complementary', { name: 'Sidebar' });
    const content = canvas.getByRole('region', { name: 'Content' });
    await expect(sidebar.firstElementChild).toHaveStyle({ backgroundColor: '#fff' });
    await expect(content.parentElement).toHaveStyle({ backgroundColor: '#fff' });
    const search = nav.getByRole('searchbox', { name: 'Search settings' });
    const toolbar = sidebar.querySelector('[data-toolbar="sidebar"]');
    if (!toolbar) throw new Error('Expected the sidebar toolbar.');
    const field = search.getBoundingClientRect();
    const firstGroup = nav.getByRole('heading', { name: 'Application' });
    await expect(field.top - toolbar.getBoundingClientRect().bottom).toBeLessThanOrEqual(8);
    await expect(firstGroup.getBoundingClientRect().top).toBeGreaterThan(field.bottom);
    await userEvent.type(search, 'Bráve');
    await expect(nav.getByRole('button', { name: 'Providers' })).toBeVisible();
    await expect(nav.queryByRole('region', { name: 'Connections' })).not.toBeInTheDocument();
    await userEvent.click(nav.getByRole('button', { name: 'Providers' }));
    await expect(
      within(canvas.getByRole('region', { name: 'Content' })).getByText('providers'),
    ).toBeVisible();

    await userEvent.clear(search);
    await userEvent.type(search, 'wallpaper');
    await userEvent.click(nav.getByRole('button', { name: 'Appearance' }));
    await expect(within(content).getByText('appearance')).toBeVisible();
    await userEvent.clear(search);
    await userEvent.type(search, 'unmatched');
    await expect(nav.getByRole('status')).toHaveTextContent('No settings found.');
    await userEvent.keyboard('{Escape}');
    await expect(search).toHaveValue('');
    await expect(nav.getByRole('button', { name: 'Machines' })).toBeVisible();
  },
};

export const Dark: StoryObj<typeof meta> = {
  globals: { theme: 'dark' },
  play: async ({ canvas }) => {
    await canvas.findByRole('searchbox', { name: 'Search settings' });
    const sidebar = canvas.getByRole('complementary', { name: 'Sidebar' });
    const content = canvas.getByRole('region', { name: 'Content' });
    await expect(sidebar.firstElementChild).toHaveStyle({ backgroundColor: '#000' });
    await expect(content.parentElement).toHaveStyle({ backgroundColor: '#000' });
  },
};
