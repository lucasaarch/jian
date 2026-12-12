import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, waitFor } from 'storybook/test';
import type { GatewayConnection } from '../../../shared/desktop';
import { NewAgent } from './NewAgent';

const gateway = {
  id: 'name-fixture',
  name: 'Name fixture',
  kind: 'local',
} satisfies GatewayConnection;
const meta = {
  title: 'Components/New Agent',
  component: NewAgent,
  args: { gateways: [gateway], initialGateway: gateway, onCancel: fn(), onComplete: fn() },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof NewAgent>;

export default meta;

export const CapitalizedName: StoryObj<typeof meta> = {
  beforeEach: () => {
    const fetch = window.fetch;
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const path = new URL(request.url).pathname;
      if (path === '/gateways/name-fixture/v1/providers') {
        return Response.json([{ active: true, provider: 'openai' }]);
      }
      if (path === '/gateways/name-fixture/v1/agents' && request.method === 'POST') {
        const agent = await request.json();
        return Response.json({ id: 'fixture-agent', ...agent }, { status: 201 });
      }
      return fetch(input, init);
    };
    return () => {
      window.fetch = fetch;
    };
  },
  play: async ({ args, canvas, userEvent }) => {
    const name = await canvas.findByRole('textbox', { name: 'Agent name' });
    await expect(canvas.getByText('Your Agent')).toHaveStyle({ textTransform: 'uppercase' });
    await userEvent.click(canvas.getByRole('button', { name: 'Developer' }));
    const create = canvas.getByRole('button', { name: 'Create agent' });
    for (const [index, typed] of ['JIAN', 'jian', 'JIAN nova'].entries()) {
      await userEvent.clear(name);
      await userEvent.type(name, typed);
      await expect(name).toHaveValue(typed);
      await userEvent.click(create);
      await waitFor(() =>
        expect(args.onComplete).toHaveBeenNthCalledWith(
          index + 1,
          gateway.id,
          expect.objectContaining({ name: index === 2 ? 'Jian Nova' : 'Jian' }),
        ),
      );
    }
  },
};
