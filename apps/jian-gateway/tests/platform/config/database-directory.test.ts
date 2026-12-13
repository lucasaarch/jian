import { posix, win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import { config } from '../../../src/platform/config/config.js';
import { getDefaultDatabaseDirectory } from '../../../src/platform/config/database-directory.js';

describe('default database directory', () => {
  it('uses macOS Application Support', () => {
    expect(
      getDefaultDatabaseDirectory({
        platform: 'darwin',
        homeDirectory: '/Users/ada',
        environment: {},
      }),
    ).toBe(
      posix.join('/Users/ada', 'Library', 'Application Support', 'Jian', 'Gateway', 'postgres'),
    );
  });

  it('uses Windows local application data', () => {
    expect(
      getDefaultDatabaseDirectory({
        platform: 'win32',
        homeDirectory: 'C:\\Users\\ada',
        environment: { LOCALAPPDATA: 'C:\\Users\\ada\\AppData\\Local' },
      }),
    ).toBe(win32.join('C:\\Users\\ada\\AppData\\Local', 'Jian', 'Gateway', 'postgres'));
  });

  it('respects XDG_DATA_HOME and falls back to the Linux user data directory', () => {
    expect(
      getDefaultDatabaseDirectory({
        platform: 'linux',
        homeDirectory: '/home/ada',
        environment: { XDG_DATA_HOME: '/mnt/data/xdg' },
      }),
    ).toBe(posix.join('/mnt/data/xdg', 'jian', 'gateway', 'postgres'));
    expect(
      getDefaultDatabaseDirectory({
        platform: 'linux',
        homeDirectory: '/home/ada',
        environment: { XDG_DATA_HOME: 'relative/xdg' },
      }),
    ).toBe(posix.join('/home/ada', '.local', 'share', 'jian', 'gateway', 'postgres'));
  });

  it('uses the system path by default while preserving DATABASE_DIR overrides', () => {
    const override = process.env.DATABASE_DIR?.trim();
    expect(config.DATABASE_DIR).toBe(override || getDefaultDatabaseDirectory());
    if (!override) expect(config.DATABASE_DIR).not.toContain('data/postgres');
  });
});
