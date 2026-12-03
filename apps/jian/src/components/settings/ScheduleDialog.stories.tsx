import type { ScheduleView } from '@jian/protocol';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fireEvent, fn, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { ScheduleDialog } from './ScheduleDialog';

const schedule: ScheduleView = {
  id: 'schedule-1',
  name: 'Morning summary',
  instruction: 'Tell me what needs me.',
  at: null,
  cron: '0 9 * * 1-5',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  enabled: true,
  nextRunAt: '2026-01-02T09:00:00Z',
  lastRunAt: null,
  lastError: null,
  thread: null,
  createdAt: '2026-01-01T00:00:00Z',
};

const meta = {
  title: 'Components/Settings/Schedule Dialog',
  component: ScheduleDialog,
  args: {
    open: true,
    schedule: null,
    busy: false,
    onCreate: fn(),
    onUpdate: fn(),
    onOpenChange: fn(),
  },
} satisfies Meta<typeof ScheduleDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

const say = async () => {
  await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Report');
  await userEvent.type(screen.getByRole('textbox', { name: 'What to do' }), 'Write it.');
};
const pick = async (label: string, option: string) => {
  await userEvent.click(screen.getByRole('combobox', { name: label }));
  await userEvent.click(await screen.findByRole('option', { name: option }));
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
};
const create = () => userEvent.click(screen.getByRole('button', { name: 'Create' }));
const what = {
  name: 'Report',
  instruction: 'Write it.',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};

export const EveryDay: Story = {
  play: async ({ args }) => {
    await expect(await screen.findByRole('button', { name: 'Create' })).toBeDisabled();
    await say();
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '07:05' } });
    await create();
    await expect(args.onCreate).toHaveBeenCalledWith({ ...what, cron: '5 7 * * *' });
  },
};

export const EveryWeekday: Story = {
  play: async ({ args }) => {
    await say();
    await pick('When', 'Every weekday');
    await create();
    await expect(args.onCreate).toHaveBeenCalledWith({ ...what, cron: '0 9 * * 1-5' });
  },
};

export const EveryWeek: Story = {
  play: async ({ args }) => {
    await say();
    await pick('When', 'Every week');
    await pick('Day', 'Sunday');
    await create();
    await expect(args.onCreate).toHaveBeenCalledWith({ ...what, cron: '0 9 * * 0' });
  },
};

/** The day and the time are the person's own, and are told as the moment they are. */
export const Once: Story = {
  play: async ({ args }) => {
    await say();
    await pick('When', 'Once');
    const moment = screen.getByLabelText('Day and time');
    fireEvent.change(moment, { target: { value: '2030-05-06T07:08' } });
    await create();
    await expect(args.onCreate).toHaveBeenCalledWith({
      ...what,
      at: new Date(2030, 4, 6, 7, 8).toISOString(),
    });
    fireEvent.change(moment, { target: { value: '' } });
    await expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  },
};

export const AsCron: Story = {
  play: async ({ args }) => {
    await say();
    await pick('When', 'As a cron expression says');
    const field = screen.getByRole('textbox', { name: 'Cron expression' });
    await userEvent.clear(field);
    await expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    await userEvent.type(field, ' */15 8-18 * * * ');
    await create();
    await expect(args.onCreate).toHaveBeenCalledWith({ ...what, cron: '*/15 8-18 * * *' });
  },
};

/** What is not changed is not told: the time it has is not counted again. */
export const Changes: Story = {
  args: { schedule },
  play: async ({ args }) => {
    const save = await screen.findByRole('button', { name: 'Save' });
    await expect(screen.getByRole('combobox', { name: 'When' })).toHaveTextContent('Every weekday');
    await expect(screen.getByLabelText('Time')).toHaveValue('09:00');
    await expect(save).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', { name: 'What to do' }), ' In a line.');
    await userEvent.click(save);
    await expect(args.onUpdate).toHaveBeenCalledWith({
      id: 'schedule-1',
      name: 'Morning summary',
      instruction: 'Tell me what needs me. In a line.',
    });
  },
};

export const AnotherTime: Story = {
  args: { schedule },
  play: async ({ args }) => {
    await pick('When', 'Every week');
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '18:30' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(args.onUpdate).toHaveBeenCalledWith({
      id: 'schedule-1',
      name: 'Morning summary',
      instruction: 'Tell me what needs me.',
      cron: '30 18 * * 1',
      timeZone: what.timeZone,
    });
  },
};

/** One that is over is given another time, and starts from the one it had. */
export const OnceMore: Story = {
  args: {
    schedule: { ...schedule, cron: null, at: new Date(2026, 0, 2, 9, 5).toISOString() },
  },
  play: async ({ args }) => {
    const moment = await screen.findByLabelText('Day and time');
    await expect(moment).toHaveValue('2026-01-02T09:05');
    await expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(moment, { target: { value: '2031-01-02T10:00' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(args.onUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ at: new Date(2031, 0, 2, 10, 0).toISOString() }),
    );
  },
};

/** One nobody here would have chosen is shown as it is written, with the zone it is read in. */
export const FromElsewhere: Story = {
  args: { schedule: { ...schedule, cron: '*/20 8-18 * * *', timeZone: 'Pacific/Niue' } },
  play: async ({ args }) => {
    const field = await screen.findByRole('textbox', { name: 'Cron expression' });
    await expect(field).toHaveValue('*/20 8-18 * * *');
    await expect(screen.getByText(/read in Pacific\/Niue time/)).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'What to do' }), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await expect(mocked(args.onUpdate).mock.lastCall?.[0]).not.toHaveProperty('timeZone');
  },
};
