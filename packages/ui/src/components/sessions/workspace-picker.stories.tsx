import type { Meta, StoryObj } from '@storybook/react-vite';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { expect, waitFor, within } from 'storybook/test';
import { keys } from '../../lib/query/keys';
import {
  FROM_SCRATCH,
  useWorkspaces,
  type WorkspaceChoice,
} from '../../lib/stores/workspace-choice';
import { ThisMachineProvider } from '../../lib/this-machine';
import { ProjectPicker } from './workspace-picker';

const meta = { title: 'ChatHistory/Project picker' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

function Preview() {
  const [choice, setChoice] = useState<WorkspaceChoice>(FROM_SCRATCH);
  const [client] = useState(() => {
    useWorkspaces.setState({ folders: ['/work/atlas', '/work/harbor'], next: undefined });
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    query.setQueryData(keys.gateway, { status: 'ok', version: '1.0.0', mode: 'local' });
    return query;
  });

  return (
    <QueryClientProvider client={client}>
      <ThisMachineProvider
        value={{ pickFolder: async () => '/work/atlas', machineId: 'local', ownGateway: false }}
      >
        <main className="flex min-h-80 items-end p-8">
          <ProjectPicker choice={choice} onChange={setChoice} />
        </main>
      </ThisMachineProvider>
    </QueryClientProvider>
  );
}

export const Folders: Story = {
  render: () => <Preview />,
  async play({ canvas, canvasElement, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Project' }));
    const popup = await within(canvasElement.ownerDocument.body).findByRole('searchbox', {
      name: 'Search folders',
    });
    await waitFor(() => expect(popup).toBeVisible());
    await waitFor(() => expect(canvasElement.ownerDocument.body).toHaveTextContent('/work/atlas'));
    await expect(within(canvasElement.ownerDocument.body).getByText('/work/harbor')).toBeVisible();
  },
};
