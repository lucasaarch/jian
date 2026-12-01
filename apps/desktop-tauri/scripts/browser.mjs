// Fetches the browser the app carries on Windows, Obscura: the one release this file names,
// taken only if it is what it was when its hash was written here. Run before the app is built.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const VERSION = 'v0.2.7';
const BUILDS = {
  'win32-x64': {
    triple: 'x86_64-pc-windows-msvc',
    file: 'obscura-x86_64-windows.zip',
    sha256: 'be983b663552e11faf8c1e07696578bad622dbeb48afb9f59036032ca8e97fb3',
  },
};

const build = BUILDS[`${process.platform}-${process.arch}`];
if (!build) throw new Error(`There is no browser for ${process.platform} on ${process.arch}.`);

const exe = process.platform === 'win32' ? '.exe' : '';
const folder = join(import.meta.dirname, '../src-tauri/binaries');
const binary = join(folder, `obscura-${build.triple}${exe}`);
// What is there is of the release named here, and whole: written last.
const stamp = join(folder, '.obscura');

if (!existsSync(binary) || !existsSync(stamp) || readFileSync(stamp, 'utf8') !== build.sha256) {
  const address = `https://github.com/h4ckf0r0day/obscura/releases/download/${VERSION}/${build.file}`;
  console.log(`Fetching the browser the app carries: ${address}`);
  const answer = await fetch(address);
  if (!answer.ok) throw new Error(`${address} answered ${answer.status}.`);
  const archive = Buffer.from(await answer.arrayBuffer());
  const sha256 = createHash('sha256').update(archive).digest('hex');
  if (sha256 !== build.sha256)
    throw new Error(`${build.file} is not what it was: its hash is ${sha256}.`);

  const opened = mkdtempSync(join(tmpdir(), 'jian-browser-'));
  try {
    writeFileSync(join(opened, build.file), archive);
    // Windows has it too, and there it opens a zip.
    const tar = exe ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/tar.exe') : 'tar';
    execFileSync(tar, ['-xf', build.file], { cwd: opened });
    mkdirSync(folder, { recursive: true });
    rmSync(stamp, { force: true });
    copyFileSync(join(opened, `obscura${exe}`), binary);
    chmodSync(binary, 0o755);
    writeFileSync(stamp, build.sha256);
  } finally {
    rmSync(opened, { recursive: true, force: true });
  }
}
