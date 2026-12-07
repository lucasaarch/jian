import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent } from 'storybook/test';
import { useUpdateStore } from '../../stores/updateStore';
import { PageRoom } from '../../storybook/settings';
import { mockTauri } from '../../storybook/tauri';
import { UpdatesPage } from './UpdatesPage';

const meta = {
  title: 'Components/Settings/Updates Page',
  component: UpdatesPage,
  beforeEach: () => {
    mockTauri('macos');
    useUpdateStore.setState({ previews: false, status: 'current', request: 0 });
    return () => useUpdateStore.setState({ previews: false, status: 'idle', request: 0 });
  },
  render: () => (
    <PageRoom>
      <UpdatesPage />
    </PageRoom>
  ),
} satisfies Meta<typeof UpdatesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const ChecksAndChoosesChannel: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('Jian is up to date.');
    const previews = canvas.getByRole('switch', { name: 'Include pre-releases' });
    await expect(previews).not.toBeChecked();
    await userEvent.click(previews);
    await expect(previews).toBeChecked();
    const check = canvas.getByRole('button', { name: 'Check for updates' });
    await userEvent.click(check);
    await expect(check).toBeDisabled();
    await expect(canvas.getByRole('status')).toHaveTextContent('Checking for updates');
  },
};
