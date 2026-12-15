import { describe, expect, it } from 'vitest';
import { BundledPostgres } from '../../src/platform/database/bundled-postgres.js';

describe('Windows embedded PostgreSQL launcher', () => {
  it('uses the bundled pg_ctl with separate arguments and waits for both operations', async () => {
    const control = 'C:\\Jian App\\PostgreSQL\\pg_ctl.exe';
    const directory = 'C:\\Users\\Ada Smith\\Jian\\postgres';
    const execute = async (file: string, args: string[]) => {
      expect(file).toBe(control);
      expect(args).toContain('-D');
      expect(args[args.indexOf('-D') + 1]).toBe(directory);
      expect(args).toContain('-w');
      if (args.includes('start')) {
        expect(args).toContain('-o');
        expect(args[args.indexOf('-o') + 1]).toMatch(/^-h 127\.0\.0\.1 -p 54321 /);
      }
      operations.push(args[0]);
    };
    const operations: (string | undefined)[] = [];
    const server = new BundledPostgres(control, directory, 54321, execute);
    await server.start();
    await server.stop();
    expect(operations).toEqual(['start', 'stop']);
  });
});
