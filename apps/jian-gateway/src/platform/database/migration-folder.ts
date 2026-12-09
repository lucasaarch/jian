import { existsSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

export function resolveMigrationsFolder(moduleUrl: string): string {
  let directory = dirname(fileURLToPath(moduleUrl));
  const root = parse(directory).root;

  while (true) {
    const migrationsFolder = join(directory, 'migrations');
    if (existsSync(join(migrationsFolder, 'meta', '_journal.json'))) return migrationsFolder;
    if (directory === root) break;
    directory = dirname(directory);
  }

  throw new Error(`Could not locate the gateway migrations folder from ${moduleUrl}.`);
}
