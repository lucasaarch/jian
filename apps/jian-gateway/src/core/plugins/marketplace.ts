import { builtinSkillNames } from '#gateway/core/skills/builtin-skills.js';
import {
  type SkillDefinition,
  type SkillDocument,
  skillDefinition,
} from '#gateway/core/skills/workspace-skills.js';

export class MarketplaceError extends Error {}

export type MarketplaceSource = { repository: string; commit: string; plugin: string };
type Entry = {
  name: string;
  description?: string;
  category?: string;
  path?: string;
  reason?: string;
};
type File = { path: string; size: number };
export type MarketplaceSkill = SkillDefinition & { path: string };
export interface MarketplaceReader {
  head(repository: string): Promise<string>;
  text(repository: string, commit: string, path: string, byteLimit: number): Promise<string | null>;
  files(repository: string, commit: string): Promise<File[]>;
}

export interface MarketplaceSkillStore {
  install(
    tenantId: string,
    source: MarketplaceSource,
    skills: MarketplaceSkill[],
  ): Promise<string[]>;
}

const manifestPaths = ['.claude-plugin/marketplace.json', '.agents/plugins/marketplace.json'];
const commitPattern = /^[0-9a-f]{40}$/;
const safePath = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
const installedParts = ['.mcp.json', 'hooks', 'agents', 'commands', 'scripts'];
const maxSkillBytes = 16_000;

export function marketplaceRepository(input: string) {
  const candidate = input
    .trim()
    .replace(/^https:\/\/github\.com\//i, '')
    .replace(/\/$/, '')
    .replace(/\.git$/i, '');
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/.test(candidate) ||
    candidate.split('/').some((part) => part === '.' || part === '..')
  ) {
    throw new MarketplaceError('Use a public GitHub repository as owner/repo or a github.com URL.');
  }
  return candidate.toLowerCase();
}

function inRepository(raw: unknown): string | undefined {
  if (raw === '.' || raw === './') return '';
  if (typeof raw !== 'string' || raw.length > 400) return undefined;
  const path = raw.replace(/^\.\//, '').replace(/\/$/, '');
  return safePath.test(path) && !path.split('/').some((part) => part === '.' || part === '..')
    ? path
    : undefined;
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function label(value: unknown, length: number) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, length) : undefined;
}

function manifestText(
  input: string | null,
): (Record<string, unknown> & { plugins: unknown[] }) | undefined {
  if (input === null) return undefined;
  try {
    const json = object(JSON.parse(input));
    if (Array.isArray(json.plugins) && json.plugins.length <= 250)
      return { ...json, plugins: json.plugins as unknown[] };
  } catch {
    // Both a bad JSON document and an absent plugins array are invalid.
  }
  throw new MarketplaceError('A marketplace manifest is invalid or lists too many plugins.');
}

export class Marketplace {
  constructor(
    private readonly reader: MarketplaceReader,
    private readonly store: MarketplaceSkillStore,
    private readonly document: SkillDocument,
  ) {}

  async catalog(input: string, pin?: string) {
    const repository = marketplaceRepository(input);
    const commit = pin ?? (await this.reader.head(repository));
    if (!commitPattern.test(commit))
      throw new MarketplaceError('Expected an exact GitHub commit SHA.');
    const manifests = (
      await Promise.all(
        manifestPaths.map((path) => this.reader.text(repository, commit, path, 160_000)),
      )
    )
      .map(manifestText)
      .filter((manifest) => manifest !== undefined);
    if (!manifests.length)
      throw new MarketplaceError('No Codex or Claude marketplace manifest was found.');
    const name =
      manifests
        .map(
          (manifest) =>
            label(object(manifest.interface).displayName, 160) ?? label(manifest.name, 160),
        )
        .find(Boolean) ?? repository;
    const entries = new Map<string, Entry>();
    for (const manifest of manifests) {
      for (const [index, item] of manifest.plugins.entries()) {
        const row = object(item);
        const key = label(row.name, 100) ?? `Entry ${index + 1}`;
        if (entries.has(key)) continue;
        const source = object(row.source);
        const path = inRepository(
          typeof row.source === 'string'
            ? row.source
            : source.source === 'local'
              ? source.path
              : undefined,
        );
        const reason = !label(row.name, 100)
          ? 'This marketplace entry has no name.'
          : path === undefined
            ? 'Only sources inside this marketplace repository can be installed.'
            : undefined;
        entries.set(key, {
          name: key,
          description: label(row.description, 500),
          category: label(row.category, 100),
          ...(reason ? { reason } : { path }),
        });
      }
    }
    return {
      repository,
      commit,
      name,
      entries: [...entries.values()].map(({ path, ...entry }) => ({
        ...entry,
        available: path !== undefined,
        ...(path !== undefined ? { path } : {}),
      })),
    };
  }

  private async bundle(source: MarketplaceSource, selected?: ReadonlySet<string>) {
    const catalog = await this.catalog(source.repository, source.commit);
    const entry = catalog.entries.find((item) => item.name === source.plugin && item.available);
    if (!entry || entry.path === undefined)
      throw new MarketplaceError('This plugin is not available.');
    const prefix = entry.path ? `${entry.path}/` : '';
    const files = (await this.reader.files(catalog.repository, catalog.commit)).flatMap((file) => {
      if (!file.path.startsWith(prefix)) return [];
      const path = file.path.slice(prefix.length);
      return inRepository(path) !== undefined ? [{ ...file, path }] : [];
    });
    const candidates = files.filter(
      ({ path }) => path === 'SKILL.md' || /^skills\/[a-zA-Z0-9._-]+\/SKILL\.md$/.test(path),
    );
    if (candidates.length > 32)
      throw new MarketplaceError('This plugin has too many skills to preview safely.');
    const unsupported = installedParts.filter((part) =>
      files.some(({ path }) => path === part || path.startsWith(`${part}/`)),
    );
    if (files.some(({ path }) => path.startsWith('skills/') && !path.endsWith('/SKILL.md')))
      unsupported.push('skill support files');
    const skills: MarketplaceSkill[] = [];
    for (const candidate of candidates) {
      if (selected && !selected.has(candidate.path)) continue;
      if (candidate.size > maxSkillBytes) {
        unsupported.push(`${candidate.path} (too large)`);
        continue;
      }
      const raw = await this.reader.text(
        catalog.repository,
        catalog.commit,
        prefix + candidate.path,
        maxSkillBytes,
      );
      const definition = skillDefinition.safeParse(raw && this.document.parse(raw));
      if (!definition.success || builtinSkillNames.has(definition.data.name)) {
        unsupported.push(`${candidate.path} (invalid or reserved skill name)`);
        continue;
      }
      skills.push({ path: candidate.path, ...definition.data });
    }
    return { name: entry.name, repository: catalog.repository, skills, unsupported };
  }

  async preview(source: MarketplaceSource) {
    const { name, skills, unsupported } = await this.bundle(source);
    return { name, unsupported, skills };
  }

  async install(tenantId: string, source: MarketplaceSource, paths: readonly string[]) {
    const chosen = new Set(paths);
    const bundle = await this.bundle(source, chosen);
    const found = new Set(bundle.skills.map(({ path }) => path));
    if ([...chosen].some((path) => !found.has(path))) {
      throw new MarketplaceError('One or more selected skills are not available in this commit.');
    }
    if (new Set(bundle.skills.map(({ name }) => name)).size !== bundle.skills.length) {
      throw new MarketplaceError('Select only one file for each skill name.');
    }
    const installed = await this.store.install(
      tenantId,
      { ...source, repository: bundle.repository },
      bundle.skills,
    );
    return {
      installed,
      skipped: bundle.skills.map(({ name }) => name).filter((name) => !installed.includes(name)),
    };
  }
}
