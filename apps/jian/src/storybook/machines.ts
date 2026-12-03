import type { DeviceSummary, MachineSummary } from '@jian/protocol';

/** A machine that is on. */
export const machine = (extra: Partial<MachineSummary> = {}): MachineSummary => ({
  id: 'machine-1',
  name: 'Studio',
  status: 'online',
  os: 'macos',
  arch: 'aarch64',
  hostname: 'studio.local',
  system: 'macOS 15.4',
  workerVersion: '0.1.0',
  capabilities: ['shell', 'files'],
  createdAt: '2026-01-01T00:00:00Z',
  lastSeenAt: '2026-01-02T10:00:00Z',
  ...extra,
});

/** One that was just made: nothing is known of it but its name. */
export const unseen = (extra: Partial<MachineSummary> = {}): MachineSummary =>
  machine({
    status: 'offline',
    os: null,
    arch: null,
    hostname: null,
    system: null,
    workerVersion: null,
    capabilities: [],
    lastSeenAt: null,
    ...extra,
  });

/** A phone that has opened the app. */
export const phone = (extra: Partial<DeviceSummary> = {}): DeviceSummary => ({
  id: 'device-1',
  name: 'Pocket',
  platform: 'ios',
  createdAt: '2026-01-01T00:00:00Z',
  lastSeenAt: '2026-01-02T10:00:00Z',
  revoked: false,
  ...extra,
});
