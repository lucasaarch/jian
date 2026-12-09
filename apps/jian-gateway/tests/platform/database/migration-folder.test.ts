import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveMigrationsFolder } from '../../../src/platform/database/migration-folder.js';

describe('resolveMigrationsFolder', () => {
  let fixture: string | undefined;

  afterEach(async () => {
    if (fixture) await rm(fixture, { recursive: true, force: true });
    fixture = undefined;
  });

  it('finds package migrations above the compiled module directory', async () => {
    fixture = await mkdtemp(join(tmpdir(), 'jian-migrations-'));
    const modulePath = join(fixture, 'dist', 'src', 'platform', 'database', 'postgres-database.js');
    const migrationsFolder = join(fixture, 'migrations');
    await mkdir(dirname(modulePath), { recursive: true });
    await mkdir(join(migrationsFolder, 'meta'), { recursive: true });
    await writeFile(join(migrationsFolder, 'meta', '_journal.json'), '{}');

    expect(resolveMigrationsFolder(pathToFileURL(modulePath).href)).toBe(migrationsFolder);
  });
});
