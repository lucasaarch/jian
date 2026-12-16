import { createHmac, randomBytes } from 'node:crypto';
import { lstat, open, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import type {
  ImportCandidate,
  LocalImportSource,
  LocalImportSourceReader,
} from '#gateway/core/imports/local-imports.js';
import { mcpServerSpec, stdioMcpServerSpec } from '#gateway/platform/config/mcp-config.js';
import { skillDocument } from '#gateway/platform/runtime/skill-document.js';

const MAX_CONFIG_BYTES = 512 * 1024;
const MAX_SKILL_BYTES = 30_000;
const MAX_CANDIDATES = 100;
const previewKey = randomBytes(32);

async function readText(path: string, limit: number) {
  const type = await lstat(path).catch(() => undefined);
  if (!type?.isFile() || type.size > limit) return undefined;
  const file = await open(path, 'r').catch(() => undefined);
  if (!file) return undefined;
  try {
    const bytes = Buffer.alloc(limit + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length);
    return bytesRead <= limit ? bytes.toString('utf8', 0, bytesRead) : undefined;
  } finally {
    await file.close();
  }
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function candidateId(kind: ImportCandidate['kind'], name: string, value: unknown) {
  return `${kind}:${name}:${createHmac('sha256', previewKey).update(JSON.stringify(value)).digest('hex').slice(0, 24)}`;
}

function mcpCandidate(name: string, raw: unknown): ImportCandidate {
  const value = object(raw);
  const safeName = name.toLowerCase();
  const item: ImportCandidate = { kind: 'mcp', name, id: candidateId('mcp', safeName, value) };
  if (value.enabled === false)
    return { ...item, issue: 'This server is disabled in the source installation.' };
  if (value.type === 'sse') return { ...item, issue: 'SSE MCP servers cannot be imported.' };
  const parsed =
    value.type === 'stdio' || value.command !== undefined
      ? parseStdio(safeName, value)
      : parseHttp(safeName, value);
  if ('issue' in parsed) return { ...item, issue: parsed.issue };
  const { connection } = parsed;
  const disabled = value.disabled_tools;
  if (Array.isArray(disabled) && disabled.length) {
    if (!connection.tools)
      return { ...item, issue: 'Set an explicit tool allowlist before importing this server.' };
    connection.tools = connection.tools.filter((tool) => !disabled.includes(tool));
  }
  return { ...item, name: connection.name, connection };
}

function parseStdio(name: string, value: Record<string, unknown>) {
  return asConnection(
    stdioMcpServerSpec.safeParse({
      name,
      command: value.command,
      args: value.args,
      cwd: value.cwd,
      env: value.env,
      envVars: value.env_vars,
      tools: value.enabled_tools,
    }),
  );
}

function parseHttp(name: string, value: Record<string, unknown>) {
  if (typeof value.url !== 'string')
    return { issue: 'This server has no Streamable HTTP URL or STDIO command.' } as const;
  if (/\$\{/.test(value.url) || value.bearer_token_env_var || value.oauth || value.env_http_headers)
    return {
      issue: 'This server uses authentication or URL settings that must be configured in Jian.',
    } as const;
  const headers = Object.entries(object(value.headers ?? value.http_headers));
  const authorization = headers.find(([key]) => key.toLowerCase() === 'authorization')?.[1];
  const bearer =
    typeof authorization === 'string'
      ? /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(authorization)?.[1]
      : undefined;
  if (headers.length !== (bearer ? 1 : 0))
    return { issue: 'This server uses headers that must be configured in Jian.' } as const;
  return asConnection(
    mcpServerSpec.safeParse({
      name,
      url: value.url,
      bearerToken: bearer,
      tools: value.enabled_tools,
    }),
  );
}

function asConnection<T>(parsed: { success: true; data: T } | { success: false }) {
  return parsed.success
    ? { connection: parsed.data }
    : ({ issue: 'This server configuration is incompatible with Jian.' } as const);
}

async function skillCandidates(directory: string) {
  const children = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const skillDirs = children
    .filter((child) => child.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, MAX_CANDIDATES);
  const candidates: ImportCandidate[] = [];
  for (const child of skillDirs) {
    const markdown = await readText(join(directory, child.name, 'SKILL.md'), MAX_SKILL_BYTES);
    const { name, description, instructions } = object(markdown && skillDocument.parse(markdown));
    if (
      typeof name !== 'string' ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(name) ||
      typeof description !== 'string' ||
      !description.trim() ||
      description.length > 1_024 ||
      typeof instructions !== 'string'
    )
      continue;
    const skill = { name, description: description.trim(), instructions };
    candidates.push({ id: candidateId('skill', name, skill), kind: 'skill', name, skill });
  }
  return candidates;
}

export class LocalInstallationReader implements LocalImportSourceReader {
  constructor(
    private readonly home = homedir(),
    private readonly codexHome = process.env.CODEX_HOME || join(home, '.codex'),
    private readonly claudeHome = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'),
  ) {}

  async read(source: LocalImportSource): Promise<ImportCandidate[]> {
    const path =
      source === 'codex' ? join(this.codexHome, 'config.toml') : join(this.home, '.claude.json');
    const config = await readText(path, MAX_CONFIG_BYTES);
    let entries: Record<string, unknown> = {};
    try {
      if (config) {
        entries =
          source === 'codex'
            ? object(object(parseToml(config)).mcp_servers)
            : object(object(JSON.parse(config)).mcpServers);
      }
    } catch {
      // Skills can still be previewed even when the source MCP file cannot be parsed.
    }
    const folders =
      source === 'codex'
        ? [join(this.home, '.agents', 'skills'), join(this.codexHome, 'skills')]
        : [join(this.claudeHome, 'skills')];
    const found = (await Promise.all(folders.map(skillCandidates))).flat();
    const unique = found.filter(
      (item, index) => found.findIndex(({ name }) => name === item.name) === index,
    );
    return [
      ...Object.entries(entries)
        .slice(0, MAX_CANDIDATES)
        .map(([name, value]) => mcpCandidate(name, value)),
      ...unique.slice(0, MAX_CANDIDATES),
    ];
  }
}
