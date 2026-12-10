import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import openapiTS, { astToString } from 'openapi-typescript';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const schema = execFileSync(
  'pnpm',
  ['--filter', '@jian/jian-gateway', 'exec', 'tsx', 'src/export-openapi.ts'],
  { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' },
);
const types =
  '// Generated from jian-gateway OpenAPI. Run pnpm protocol:generate.\n' +
  astToString(await openapiTS(JSON.parse(schema)));
const output = new URL('../src/generated.ts', import.meta.url);
if (process.argv.includes('--check')) {
  if ((await readFile(output, 'utf8').catch(() => '')) !== types) {
    console.error('Protocol types are stale. Run pnpm protocol:generate.');
    process.exitCode = 1;
  }
} else {
  await writeFile(output, types);
}
