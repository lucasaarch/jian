'use client';

import { useId } from 'react';
import { ranOnce } from '../../components/schedules/list';
import { SettingsRow, StatusPill, SwitchControl } from '../../kit';
import type { Schedule } from '../../lib/api';
import { describeCron, inZone } from '../../lib/time';

/**
 * How a schedule stands, in pills: when it runs, then whether it is paused or already ran, and
 * whether its last time failed.
 */
export function SchedulePills({ item }: { item: Schedule }) {
  const ran = ranOnce(item);

  return (
    <>
      <StatusPill>
        {item.cron ? describeCron(item.cron) : item.at ? inZone(item.at, item.timeZone) : 'No time'}
      </StatusPill>
      {ran && <StatusPill tone="good">Ran</StatusPill>}
      {!ran && !item.enabled && <StatusPill>Paused</StatusPill>}
      {item.lastError && <StatusPill tone="bad">Failed</StatusPill>}
    </>
  );
}

/**
 * Whether it runs. The switch moves the moment it is pressed, while the gateway is told; refused,
 * it goes back to what the gateway holds. A single time that already ran has none: it will not
 * run again.
 */
export function ScheduleSwitch({
  item,
  onSwitch,
}: {
  item: Schedule;
  onSwitch: (enabled: boolean) => void;
}) {
  const label = useId();
  return (
    <SettingsRow
      title={<span id={label}>Active</span>}
      description="Pause this schedule to skip future runs without deleting it."
    >
      <SwitchControl checked={item.enabled} onCheckedChange={onSwitch} labelledBy={label} />
    </SettingsRow>
  );
}
