import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen } from 'storybook/test';
import { ChatContextBar, type ChatProject } from './ChatContextBar';

const gateways = [
  {
    id: 'local',
    name: 'This device',
    local: true,
    available: true,
    agents: [{ id: 'basil', name: 'Basil' }],
  },
  {
    id: 'work',
    name: 'Studio server',
    local: false,
    available: true,
    agents: [{ id: 'atlas', name: 'Atlas' }],
  },
  { id: 'archive', name: 'Archive server', local: false, available: false, agents: [] },
];

function Example({ saved = false }: { saved?: boolean }) {
  const [gatewayId, setGatewayId] = useState('local');
  const [project, setProject] = useState<ChatProject | undefined>(
    saved ? { kind: 'github', repository: 'studio/field-notes' } : undefined,
  );
  return (
    <div className="min-h-[32rem] bg-canvas text-ink">
      <div className="flex h-12 items-center border-b border-glass-edge px-4">
        <ChatContextBar
          gatewayId={gatewayId}
          gateways={gateways}
          saved={saved}
          onGateway={(gateway) => {
            setGatewayId(gateway);
            setProject(undefined);
          }}
          project={project}
          onProject={setProject}
          onPickFolder={
            gatewayId === 'local' ? async () => '/home/basil/Projects/Field Notes' : undefined
          }
          onRepositoryOpen={() => {}}
          repositories={{
            connected: true,
            items: [
              { name: 'studio/field-notes', private: true },
              { name: 'studio/design-system', private: false },
            ],
          }}
        />
      </div>
    </div>
  );
}

const meta = {
  title: 'Components/Chat context',
  component: Example,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof Example>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SelectProject: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Project: No project' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Choose a folder…' }));
    const selected = await canvas.findByRole('button', { name: 'Project: Field Notes' });
    await userEvent.click(selected);
    await userEvent.click(await screen.findByRole('button', { name: 'GitHub repositories' }));
    await userEvent.type(await screen.findByRole('searchbox'), 'field');
    await expect(
      screen.queryByRole('button', { name: 'studio/design-system' }),
    ).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /studio\/field-notes/ }));
    await expect(canvas.getByRole('button', { name: 'Project: studio/field-notes' })).toBeVisible();
  },
};
export const SwitchGateway: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Gateway: This device' }));
    await expect(await screen.findByText('Archive server')).toBeVisible();
    await userEvent.click(await screen.findByRole('button', { name: 'Atlas' }));
    await expect(canvas.getByRole('button', { name: 'Gateway: Studio server' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Project: No project' }));
    await expect(await screen.findByRole('button', { name: 'Choose a folder…' })).toBeDisabled();
  },
};
export const SavedChat: Story = { args: { saved: true } };
export const Header: Story = {};
