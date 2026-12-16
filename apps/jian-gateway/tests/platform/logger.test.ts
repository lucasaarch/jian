import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

it('redacts credentials in application and HTTP logs and keeps stdout available for CLI output', async () => {
  const module = new URL('../../src/logger.ts', import.meta.url);
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `
      import { info, httpLogger } from ${JSON.stringify(module.href)};
      info('Connected to database', {
        databaseUrl: 'postgres://agent:secret@db.example/jian',
        databaseMode: 'external',
      });
      httpLogger.child({ reqId: 'request-1' }).warn(
        { headers: { authorization: 'Bearer fixture-secret' } },
        'Request failed',
      );
    `,
  ]);

  expect(stdout).toBe('');
  expect(stderr).not.toContain('secret');
  expect(stderr).not.toContain('db.example');
  const entries = stderr
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(entries).toEqual([
    expect.objectContaining({ databaseMode: 'external' }),
    expect.objectContaining({ reqId: 'request-1' }),
  ]);
});
