import { win32 } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { WindowsPostgres } from '../../src/platform/database/windows-postgres.js';

describe('Windows embedded PostgreSQL launcher', () => {
  it('uses the bundled pg_ctl with separate arguments and waits for both operations', async () => {
    const control = 'C:\\Jian App\\PostgreSQL\\pg_ctl.exe';
    const directory = 'C:\\Users\\Ada Smith\\Jian\\postgres';
    const execute = vi.fn(async () => {});
    const server = new WindowsPostgres(control, directory, 54321, execute);
    await server.start();
    await server.stop();
    expect(execute.mock.calls).toEqual([
      [
        control,
        [
          'start',
          '-D',
          directory,
          '-l',
          win32.join(directory, 'pg_ctl.log'),
          '-o',
          '-h 127.0.0.1 -p 54321',
          '-w',
          '-t',
          '20',
        ],
      ],
      [control, ['stop', '-D', directory, '-m', 'fast', '-w', '-t', '20']],
    ]);
  });
});
