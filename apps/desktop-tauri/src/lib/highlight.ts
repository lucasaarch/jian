/** A piece of a line, and what it is: the classes the colours are given by. */
export interface Piece {
  text: string;
  className: string;
}

export type Highlight = (text: string, language: string) => Piece[][];

/** More than this is shown as it is: colouring it would hold the app up. */
const MAX_CHARS = 200_000;

const byEnding: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  vue: 'xml',
  xml: 'xml',
  toml: 'ini',
  ini: 'ini',
  env: 'ini',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  kt: 'kotlin',
  swift: 'swift',
  java: 'java',
  cs: 'csharp',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  hpp: 'cpp',
  php: 'php',
  sh: 'bash',
  zsh: 'bash',
  bash: 'bash',
  yml: 'yaml',
  yaml: 'yaml',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  mdx: 'markdown',
  css: 'css',
  scss: 'scss',
  less: 'less',
  sql: 'sql',
  graphql: 'graphql',
  lua: 'lua',
  pl: 'perl',
  r: 'r',
  diff: 'diff',
  patch: 'diff',
};

const named: Record<string, string> = { makefile: 'makefile', dockerfile: 'bash' };

/** The language of a file by its name, or nothing. */
export function languageOf(path: string | null): string {
  const file = path?.split(/[\\/]/).at(-1)?.toLowerCase() ?? '';
  return named[file] ?? byEnding[file.split('.').at(-1) ?? ''] ?? '';
}

/** A language as someone names it: `ts`, `tsx`, `html`, `shell`. */
export const languageNamed = (name: string | undefined) => {
  const first = name?.trim().split(/[\s{]/)[0]?.toLowerCase() ?? '';
  return byEnding[first] ?? (first === 'shell' || first === 'console' ? 'bash' : first);
};

/** The text in lines, with nothing told of it. */
export const plain = (text: string): Piece[][] =>
  text.split('\n').map((line) => [{ text: line, className: '' }]);

interface Node {
  type: string;
  value?: string;
  properties?: { className?: unknown };
  children?: Node[];
}

/** A tree of what is what, as lines. One that goes over several is in each of them. */
function linesOf(nodes: Node[]): Piece[][] {
  const lines: Piece[][] = [[]];
  const walk = (node: Node, className: string) => {
    if (node.type === 'text') {
      (node.value ?? '').split('\n').forEach((text, at) => {
        if (at > 0) lines.push([]);
        if (text) lines.at(-1)?.push({ text, className });
      });
      return;
    }
    const own = node.properties?.className;
    const all = Array.isArray(own) ? [className, ...own].filter(Boolean).join(' ') : className;
    for (const child of node.children ?? []) walk(child, all);
  };
  for (const node of nodes) walk(node, '');
  return lines;
}

let loading: Promise<Highlight> | undefined;

/** What tells the words of a language apart, read when the first code is shown. */
export function loadHighlight(): Promise<Highlight> {
  loading ??= import('lowlight').then(({ common, createLowlight }): Highlight => {
    const lowlight = createLowlight(common);
    return (text, language) =>
      language && text.length <= MAX_CHARS && lowlight.registered(language)
        ? linesOf(lowlight.highlight(language, text).children as Node[])
        : plain(text);
  });
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}
