import type { ScheduleView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/schedulesApi';
import { listSchedules } from '../../platform/threadsApi';
import { choose, closed, mira, PageRoom } from '../../storybook/settings';
import { mockThreads } from '../../storybook/threads';
import { SchedulesPage } from './SchedulesPage';

const schedule = (extra: Partial<ScheduleView> = {}): ScheduleView => ({
  id: 'schedule-1',
  name: 'Morning summary',
  instruction: 'Tell me what needs me.',
  at: null,
  cron: '0 9 * * *',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  enabled: true,
  nextRunAt: '2030-01-02T09:00:00Z',
  lastRunAt: null,
  lastError: null,
  thread: null,
  createdAt: '2026-01-01T00:00:00Z',
  ...extra,
});

let gateways = 0;
let held: ScheduleView[] = [];

const meta = {
  title: 'Components/Settings/Schedules Page',
  component: SchedulesPage,
  args: { gatewayUrl: '', agent: mira, onBack: fn() },
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <PageRoom>
        <Story />
      </PageRoom>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://schedules-${gateways}.test`;
    mockThreads();
    held = [
      schedule(),
      schedule({
        id: 'schedule-2',
        name: 'Inbox sweep',
        cron: '*/30 8-18 * * 1-5',
        enabled: false,
        nextRunAt: null,
      }),
      schedule({
        id: 'schedule-3',
        name: 'Call the dentist',
        cron: null,
        at: '2026-01-02T09:00:00Z',
        enabled: false,
        nextRunAt: null,
        lastRunAt: '2026-01-02T09:00:01Z',
      }),
      schedule({
        id: 'schedule-4',
        name: 'Weekly numbers',
        cron: '30 16 * * 5',
        lastError: 'no model is set up to answer with',
      }),
    ];
    mocked(listSchedules).mockImplementation(async () => ({ items: held, nextCursor: null }));
    mocked(api.createSchedule).mockReset();
    mocked(api.createSchedule).mockImplementation(async (_url, _id, made) => {
      const now = schedule({ ...made, id: 'schedule-new' } as Partial<ScheduleView>);
      held = [...held, now];
      return now;
    });
    mocked(api.updateSchedule).mockReset();
    mocked(api.updateSchedule).mockImplementation(async (_url, _id, id, change) => {
      held = held.map((one) => (one.id === id ? ({ ...one, ...change } as ScheduleView) : one));
      return schedule();
    });
    mocked(api.deleteSchedule).mockReset();
    mocked(api.deleteSchedule).mockImplementation(async (_url, _id, id) => {
      held = held.filter((one) => one.id !== id);
      return null;
    });
  },
} satisfies Meta<typeof SchedulesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EachState: Story = {
  play: async () => {
    await expect(await screen.findByText(/^Every day at 09:00\. Next /)).toBeVisible();
    await expect(screen.getByText('Repeats on */30 8-18 * * 1-5. Off')).toBeVisible();
    await expect(screen.getByText(/It ran, and is over$/)).toBeVisible();
    await expect(screen.getByText(/^Every Friday at 16:30/)).toBeVisible();
    await expect(screen.getByText('No model is set up to answer with.')).toBeVisible();
    // What is over does not come back on.
    await expect(screen.getByRole('switch', { name: 'Call the dentist' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  },
};

export const NoneYet: Story = {
  beforeEach: () => {
    held = [];
  },
  play: async () => {
    await expect(await screen.findByText(/^Nothing yet/)).toBeVisible();
  },
};

export const TurnsOff: Story = {
  play: async ({ args }) => {
    const sign = () => screen.getByRole('switch', { name: 'Morning summary' });
    await waitFor(() => expect(sign()).toBeChecked());
    await userEvent.click(sign());
    await expect(api.updateSchedule).toHaveBeenCalledWith(args.gatewayUrl, mira.id, 'schedule-1', {
      enabled: false,
    });
    await waitFor(() => expect(sign()).not.toBeChecked());
  },
};

/** Refused, it is as it was, and why is said. */
export const StaysOff: Story = {
  beforeEach: () => {
    mocked(api.updateSchedule).mockRejectedValue(new Error('It cannot be turned on.'));
  },
  play: async () => {
    const sign = () => screen.getByRole('switch', { name: 'Inbox sweep' });
    await userEvent.click(await screen.findByRole('switch', { name: 'Inbox sweep' }));
    await expect(await screen.findByText('It cannot be turned on.')).toBeInTheDocument();
    await waitFor(() => expect(sign()).not.toBeChecked());
  },
};

export const Makes: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'New schedule' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Stand-up');
    await userEvent.type(screen.getByRole('textbox', { name: 'What to do' }), 'Say what is next.');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await expect(api.createSchedule).toHaveBeenCalledWith(args.gatewayUrl, mira.id, {
      name: 'Stand-up',
      instruction: 'Say what is next.',
      cron: '0 9 * * *',
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    await closed();
    await expect(await screen.findByText('Stand-up')).toBeVisible();
  },
};

/** Refused, what was written is still there. */
export const CouldNotBeMade: Story = {
  beforeEach: () => {
    mocked(api.createSchedule).mockRejectedValue(new Error('an agent has at most 50 schedules'));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'New schedule' }));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.type(name, 'Stand-up');
    await userEvent.type(screen.getByRole('textbox', { name: 'What to do' }), 'x');
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    await expect(await screen.findByText(/at most 50/)).toBeInTheDocument();
    await expect(name).toHaveValue('Stand-up');
  },
};

export const Changes: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Morning summary' }));
    const name = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Breakfast summary');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(api.updateSchedule).toHaveBeenCalledWith(args.gatewayUrl, mira.id, 'schedule-1', {
      name: 'Breakfast summary',
      instruction: 'Tell me what needs me.',
    });
    await closed();
    await expect(await screen.findByText('Breakfast summary')).toBeVisible();
  },
};

export const Deletes: Story = {
  play: async ({ args }) => {
    await choose('Inbox sweep', 'Delete');
    const ask = await screen.findByRole('dialog');
    await expect(api.deleteSchedule).not.toHaveBeenCalled();
    await userEvent.click(within(ask).getByRole('button', { name: 'Delete' }));
    await expect(api.deleteSchedule).toHaveBeenCalledWith(args.gatewayUrl, mira.id, 'schedule-2');
    await closed();
    await waitFor(() => expect(screen.queryByText('Inbox sweep')).toBeNull());
  },
};
