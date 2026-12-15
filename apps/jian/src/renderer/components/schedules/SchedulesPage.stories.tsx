import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, within } from 'storybook/test';
import { SchedulesPage } from './SchedulesPage';

const agent = {
  id: 'mira',
  name: 'Mira',
  role: 'developer' as const,
  avatar: null,
  gatewayId: 'fixture',
  gatewayName: 'Test gateway',
};
const date = '2026-12-15T12:00:00Z';
const schedule = {
  id: 'schedule-one',
  name: 'Review the newest draft',
  instruction: 'Read the latest draft and report open questions.',
  cron: '0 9 * * 1-5',
  timeZone: 'America/New_York',
  enabled: true,
  conversationId: null,
  model: null,
  nextRunAt: date,
  createdBy: 'owner',
  createdAt: date,
  updatedAt: date,
};
const entry = {
  id: 'run-one',
  scheduleId: schedule.id,
  createdAt: date,
  dueAt: date,
  manual: true,
  status: 'queued',
};

const meta = {
  title: 'Workspace/Schedules',
  component: SchedulesPage,
  args: { agent },
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof SchedulesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CreateAndRun: Story = {
  beforeEach() {
    const original = globalThis.fetch;
    let saved = false;
    let queued = false;
    globalThis.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const { pathname } = new URL(request.url);
      const endpoint = '/gateways/fixture/v1/agents/mira/schedules';
      if (pathname === endpoint) {
        if (request.method === 'POST') {
          const payload = await request.json();
          if (
            payload.cron !== schedule.cron ||
            payload.conversationId !== null ||
            payload.name !== schedule.name
          ) {
            return Response.json({ error: 'Unexpected schedule.' }, { status: 400 });
          }
          saved = true;
          return Response.json(schedule, { status: 201 });
        }
        return Response.json(saved ? [schedule] : []);
      }
      if (pathname === `${endpoint}/${schedule.id}`) return Response.json(schedule);
      if (pathname === `${endpoint}/${schedule.id}/history`)
        return Response.json({ runs: queued ? [entry] : [] });
      if (pathname === `${endpoint}/${schedule.id}/run`) {
        queued = true;
        return Response.json(entry, { status: 202 });
      }
      if (pathname.startsWith('/gateways/fixture/')) return Response.json([]);
      return original(input, init);
    };
    return () => {
      globalThis.fetch = original;
    };
  },
  async play({ canvas, userEvent }) {
    await userEvent.click(await canvas.findByRole('button', { name: 'New schedule' }));
    await userEvent.type(canvas.getByRole('textbox', { name: 'Name' }), schedule.name);
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Instruction' }),
      schedule.instruction,
    );
    await userEvent.click(canvas.getByRole('button', { name: 'Recurring' }));
    await userEvent.type(canvas.getByRole('textbox', { name: 'Cron expression' }), schedule.cron);
    const zone = canvas.getByRole('textbox', { name: 'Time zone' });
    await userEvent.clear(zone);
    await userEvent.type(zone, schedule.timeZone);
    await userEvent.click(canvas.getByRole('button', { name: 'Create schedule' }));
    await userEvent.click(await canvas.findByRole('button', { name: 'Run now' }));
    const history = within(canvas.getByRole('region', { name: 'Run history' }));
    await expect(await history.findByText('queued · Manual')).toBeVisible();
  },
};
