import type { ScheduleView } from '@jian/protocol';
import { when } from './format';

export type Repeat = 'once' | 'day' | 'weekdays' | 'week' | 'cron';

export const weekdays = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/** When something is to be done, as a person chose it. */
export interface Timing {
  repeat: Repeat;
  /** A day and a time of the person's own, as the field has it: `2026-01-31T09:00`. */
  moment: string;
  /** `09:00`. */
  time: string;
  /** Of the week, from Sunday. */
  day: number;
  cron: string;
}

const two = (number: number) => String(number).padStart(2, '0');

/** Tomorrow at nine: a time that is ahead, whenever it is asked. */
export function firstTiming(now = new Date()): Timing {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const date = `${next.getFullYear()}-${two(next.getMonth() + 1)}-${two(next.getDate())}`;
  return { repeat: 'day', moment: `${date}T09:00`, time: '09:00', day: 1, cron: '0 9 * * 1-5' };
}

/** As the gateway is told it, or nothing while something is missing. */
export function askedOf(timing: Timing): { at: string } | { cron: string } | null {
  if (timing.repeat === 'once') {
    const at = new Date(timing.moment);
    return Number.isNaN(at.getTime()) ? null : { at: at.toISOString() };
  }
  if (timing.repeat === 'cron') return timing.cron.trim() ? { cron: timing.cron.trim() } : null;
  const [hour, minute] = timing.time.split(':').map(Number);
  if (hour === undefined || minute === undefined || Number.isNaN(hour + minute)) return null;
  const days = { day: '*', weekdays: '1-5', week: String(timing.day) }[timing.repeat];
  return { cron: `${minute} ${hour} * * ${days}` };
}

const clock = (hour: string, minute: string) => `${two(Number(hour))}:${two(Number(minute))}`;

/** When it runs, as it is said. A repetition nobody chose from the list is shown as it is written. */
export function timeOf({ at, cron, timeZone }: ScheduleView): string {
  if (at) return when(at);
  if (!cron) return '';
  const simple = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(cron.trim());
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zone = timeZone === own ? '' : `, ${timeZone} time`;
  if (!simple) return `Repeats on ${cron}${zone}`;
  const [, minute = '', hour = '', days = ''] = simple;
  const on =
    days === '*'
      ? 'Every day'
      : days === '1-5'
        ? 'Every weekday'
        : `Every ${weekdays[Number(days)]}`;
  return `${on} at ${clock(hour, minute)}${zone}`;
}

/** Whether its one time is behind it: it cannot be turned on again. */
export const isOver = ({ at, lastRunAt }: ScheduleView, now = Date.now()) =>
  at !== null && (lastRunAt !== null || new Date(at).getTime() <= now);

/** What comes of it next. */
export function nextOf(schedule: ScheduleView): string {
  if (schedule.lastRunAt && isOver(schedule)) return 'It ran, and is over';
  if (!schedule.enabled) return 'Off';
  return schedule.nextRunAt ? `Next ${when(schedule.nextRunAt)}` : '';
}
