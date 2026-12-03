// One version for the whole repository: the Cargo workspace, its lockfile, every package.json and
// the Tauri config. `node scripts/version.mjs 0.1.0-rc.1` writes it; `--check [version|tag]`
// fails when any of them differs (or, with nothing after it, when they differ from each other).
// The release workflow runs the check against the pushed tag before it builds anything.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;

const read = (path) => readFileSync(join(root, path), 'utf8');

// Each entry reads a file's version and rewrites it. A JSON file keeps its own formatting: only
// the top-level "version" line (two-space indent, the first one) changes.
const jsonVersion = /^( {2}"version": ")([^"]*)(")/m;
const json = (path) => ({
  path,
  get: (text) => jsonVersion.exec(text)?.[2],
  set: (text, version) => text.replace(jsonVersion, `$1${version}$3`),
});

// `[workspace.package]` of the root manifest, and the crates that do not inherit it.
const tomlVersion = (section) =>
  new RegExp(`(\\[${section}\\][^\\[]*?^version = ")([^"]*)(")`, 'm');
const toml = (path, section) => ({
  path,
  get: (text) => tomlVersion(section).exec(text)?.[2],
  set: (text, version) => text.replace(tomlVersion(section), `$1${version}$3`),
});

// Cargo.lock lists every workspace crate: the packages with no `source` are the ones in this
// repository, and they all carry the workspace's version.
const lockBlock = /^\[\[package\]\]\nname = "[^"]+"\nversion = "([^"]*)"\n(?!source)/gm;
const lock = {
  path: 'Cargo.lock',
  get: (text) => [...text.matchAll(lockBlock)].map((match) => match[1]),
  set: (text, version) =>
    text.replace(lockBlock, (block, old) =>
      block.replace(`version = "${old}"`, `version = "${version}"`),
    ),
};

function packageJsonFiles() {
  const listed = execFileSync('git', ['ls-files', '--', 'package.json', '**/package.json'], {
    cwd: root,
    encoding: 'utf8',
  });
  return listed.split('\n').filter(Boolean);
}

function targets() {
  const files = packageJsonFiles()
    .map((path) => ({ path, text: read(path) }))
    // A package.json without a version (a private helper) has nothing to keep in step.
    .filter(({ text }) => jsonVersion.test(text))
    .map(({ path }) => json(path));
  return [
    toml('Cargo.toml', 'workspace\\.package'),
    lock,
    ...files,
    json('apps/jian/src-tauri/tauri.conf.json'),
  ];
}

// Every version a target holds: Cargo.lock holds one per workspace crate.
function found(target) {
  const value = target.get(read(target.path));
  return value === undefined ? [] : [value].flat();
}

function check(version) {
  const wanted = version ?? found(toml('Cargo.toml', 'workspace\\.package'))[0];
  const wrong = [];
  for (const target of targets()) {
    const values = found(target);
    if (values.length === 0) wrong.push(`${target.path}: no version found`);
    for (const value of new Set(values)) {
      if (value !== wanted) wrong.push(`${target.path}: ${value}, expected ${wanted}`);
    }
  }
  if (wrong.length > 0) {
    console.error(`The repository is not at ${wanted}:\n  ${wrong.join('\n  ')}`);
    console.error('Run `make version V=<version>` and commit the result.');
    process.exit(1);
  }
  console.log(`Every version file is at ${wanted}.`);
}

function write(version) {
  for (const target of targets()) {
    writeFileSync(join(root, target.path), target.set(read(target.path), version));
  }
  check(version);
}

function parseVersion(argument) {
  const version = argument?.replace(/^v/, '');
  if (!version || !semver.test(version)) {
    console.error(`Not a version: ${argument ?? '(none)'}. Use 1.2.3 or 1.2.3-rc.1.`);
    process.exit(2);
  }
  return version;
}

const [first, second] = process.argv.slice(2);
if (first === '--check') check(second === undefined ? undefined : parseVersion(second));
else write(parseVersion(first));
