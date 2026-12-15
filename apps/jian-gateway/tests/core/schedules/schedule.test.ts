import { describe, expect, it } from 'vitest';
import {
  coerceScheduleAt,
  nextScheduleRun,
  ScheduleValidationError,
  scheduleCreateSchema,
  schedulePatchSchema,
  validateScheduleTiming,
} from '../../../src/core/schedules/schedule.js';

const base = {
  name: 'Morning review',
  instruction: 'Review the open items.',
  conversationId: null,
  timeZone: 'America/Sao_Paulo',
};

describe('schedule validation and timing', () => {
  it('accepts one future time or a five-field cron expression', () => {
    expect(scheduleCreateSchema.safeParse({ ...base, at: '2030-01-01T08:00:00Z' }).success).toBe(
      true,
    );
    expect(scheduleCreateSchema.safeParse({ ...base, cron: '0 8 * * 1-5' }).success).toBe(true);
    expect(
      scheduleCreateSchema.safeParse({ ...base, at: '2030-01-01T08:00:00Z', cron: '0 8 * * *' })
        .success,
    ).toBe(false);
    expect(scheduleCreateSchema.safeParse({ ...base }).success).toBe(false);
  });

  it('coerces local timestamps and relative times without discarding explicit offsets', () => {
    const now = Date.parse('2026-12-15T12:00:00Z');
    expect(coerceScheduleAt('2026-12-16 08:30:00', now)).toBe('2026-12-16T08:30:00Z');
    expect(coerceScheduleAt('+15m', now)).toBe('2026-12-15T12:15:00.000Z');
    expect(coerceScheduleAt('2026-12-16T08:30:00-03:00', now)).toBe('2026-12-16T08:30:00-03:00');
  });

  it('uses the selected time zone for repeated schedules and enforces the minimum interval', () => {
    const next = nextScheduleRun(
      { cron: '0 8 * * 1-5', timeZone: 'America/Sao_Paulo' },
      new Date('2026-12-15T12:00:00Z'),
    );
    expect(next?.toISOString()).toBe('2026-12-16T11:00:00.000Z');
    expect(() =>
      validateScheduleTiming(
        { cron: '*/1 * * * *', timeZone: 'UTC' },
        new Date('2026-12-15T12:00:00Z'),
      ),
    ).toThrow(ScheduleValidationError);
  });

  it('rejects invalid time zones and past one-time schedules', () => {
    expect(
      scheduleCreateSchema.safeParse({ ...base, cron: '0 8 * * *', timeZone: 'Moon/Base' }).success,
    ).toBe(false);
    expect(() =>
      validateScheduleTiming(
        { at: '2020-01-01T00:00:00Z', timeZone: 'UTC' },
        new Date('2026-12-15T12:00:00Z'),
      ),
    ).toThrow('That time has passed.');
  });

  it('rejects timing patches that supply both scheduling modes', () => {
    expect(
      schedulePatchSchema.safeParse({ at: '2030-01-01T08:00:00Z', cron: '0 8 * * *' }).success,
    ).toBe(false);
    expect(schedulePatchSchema.safeParse({ cron: '  ' }).success).toBe(true);
  });
});

it('exposes an object-shaped tool schema for provider compatibility', async () => {
  const { scheduleTools } = await import('../../../src/core/schedules/tools.js');
  const tools = scheduleTools({} as never, 'tenant-id', 'agent-id');
  expect(tools[0]?.spec.name).toBe('manage_schedules');
  expect(tools[0]?.spec.inputSchema.type).toBe('object');
});
