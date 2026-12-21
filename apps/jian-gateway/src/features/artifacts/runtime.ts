/** Resolve and cache the self-contained browser files used inside an artifact's isolated frame. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { transform } from 'sucrase';
import type { ArtifactType } from './protocol.js';

const FILES = {
  react: ['react', 'cjs/react.production.js'],
  scheduler: ['scheduler', 'cjs/scheduler.production.js'],
  'react-dom': ['react-dom', 'cjs/react-dom.production.js'],
  'react-dom-client': ['react-dom', 'cjs/react-dom-client.production.js'],
  marked: ['marked', 'lib/marked.umd.js'],
  mermaid: ['mermaid', 'dist/mermaid.min.js'],
} as const;

type RuntimeFile = keyof typeof FILES;
const runtimeFiles = new Map<RuntimeFile, string>();
const importsAllowed = new Set(['react', 'react-dom', 'react-dom/client']);

export class ArtifactSourceError extends Error {}

function installed(name: RuntimeFile) {
  const [packageName, file] = FILES[name];
  const own = createRequire(import.meta.url);
  const from =
    packageName === 'scheduler' ? createRequire(own.resolve('react-dom/package.json')) : own;
  return join(dirname(from.resolve(`${packageName}/package.json`)), file);
}

export function runtimeSource(name: RuntimeFile) {
  const cached = runtimeFiles.get(name);
  if (cached !== undefined) return cached;

  const source = readFileSync(installed(name), 'utf8');
  runtimeFiles.set(name, source);
  return source;
}

/** Compile JSX and TypeScript on the server, while refusing dependencies the frame cannot supply. */
export function artifactSource(type: ArtifactType, source: string) {
  if (type !== 'react') return source;

  let code: string;
  try {
    code = transform(source, {
      transforms: ['jsx', 'typescript', 'imports'],
      production: true,
    }).code;
  } catch (error) {
    throw new ArtifactSourceError(
      `The React artifact does not compile: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const foreign = [...code.matchAll(/\brequire\((['"])(.+?)\1\)/g)]
    .map((match) => match[2] as string)
    .find((name) => !importsAllowed.has(name));
  if (foreign)
    throw new ArtifactSourceError(
      `A React artifact can import only react and react-dom, not "${foreign}". Include the code it needs in the artifact.`,
    );
  if (!/\bexports\.default\b/.test(code))
    throw new ArtifactSourceError('A React artifact must have a default export.');

  return code;
}

export function artifactLibraries(type: ArtifactType) {
  const names: RuntimeFile[] =
    type === 'markdown'
      ? ['marked']
      : type === 'mermaid'
        ? ['mermaid']
        : type === 'react'
          ? ['react', 'scheduler', 'react-dom', 'react-dom-client']
          : [];
  return names.map(runtimeSource);
}
