import type { ConnectorScopeView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, screen, userEvent, waitFor } from 'storybook/test';
import { theo } from '../../storybook/mcp';
import { mira } from '../../storybook/settings';
import { McpScopeField } from './McpScopeField';

const meta = {
  title: 'Components/Settings/Mcp Scope Field',
  component: McpScopeField,
  args: { agents: [mira, theo], scope: { type: 'shared' }, onChange: () => {} },
  render: (args) => {
    const [scope, setScope] = useState<ConnectorScopeView>(args.scope);
    return (
      <div className="w-96 bg-canvas p-6 text-ink">
        <McpScopeField {...args} scope={scope} onChange={setScope} />
      </div>
    );
  },
} satisfies Meta<typeof McpScopeField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EveryAgent: Story = {};

export const PicksAgents: Story = {
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Only some' }));
    const theoSwitch = await screen.findByRole('switch', { name: 'Theo' });
    await userEvent.click(theoSwitch);
    await waitFor(() => expect(theoSwitch).toBeChecked());
    await expect(screen.getByRole('switch', { name: 'Mira' })).not.toBeChecked();
  },
};
