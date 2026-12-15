import { describe, expect, it } from 'vitest';
import {
  Marketplace,
  MarketplaceError,
  type MarketplaceReader,
  marketplaceRepository,
} from '../../../src/core/plugins/marketplace.js';
import { skillDocument } from '../../../src/platform/runtime/skill-document.js';

const commit = 'a'.repeat(40);
const skill = (name: string) =>
  `---\nname: ${name}\ndescription: Water the plants.\n---\n\nCheck the soil.\n`;
const documents = new Map([
  [
    '.claude-plugin/marketplace.json',
    JSON.stringify({
      name: 'Garden',
      plugins: [
        { name: 'Soil tools', source: './soil', description: 'Compost in confidence.' },
        { name: 'Unsafe path', source: '../outside' },
        { name: 'Foreign repository', source: { source: 'github', repo: 'another/project' } },
      ],
    }),
  ],
  [
    '.agents/plugins/marketplace.json',
    JSON.stringify({
      name: 'Codex garden',
      plugins: [
        { name: 'Soil tools', source: './not-used' },
        { name: 'Planters', source: { source: 'local', path: './planters' } },
      ],
    }),
  ],
  ['soil/skills/soil/SKILL.md', skill('soil')],
  ['soil/skills/skill-creator/SKILL.md', skill('skill-creator')],
  ['soil/.mcp.json', '{}'],
  ['soil/hooks/run.js', 'throw new Error()'],
  ['soil/skills/soil/extra.sh', 'echo not executed'],
  ['planters/SKILL.md', skill('planters')],
]);

describe('Marketplace', () => {
  it('merges catalogues, prefers Claude entries and previews only validated skill content at the approved SHA', async () => {
    const reader: MarketplaceReader = {
      head: async () => commit,
      text: async (_repository, sha, path) => {
        expect(sha).toBe(commit);
        return documents.get(path) ?? null;
      },
      files: async (_repository, sha) => {
        expect(sha).toBe(commit);
        return [...documents].map(([path, text]) => ({ path, size: Buffer.byteLength(text) }));
      },
    };
    const stored = new Map<string, Set<string>>();
    const market = new Marketplace(
      reader,
      {
        async install(tenant, source, skills) {
          expect(source).toMatchObject({ commit, repository: 'acme/garden', plugin: 'Soil tools' });
          const present = stored.get(tenant) ?? new Set<string>();
          stored.set(tenant, present);
          return skills.flatMap(({ name }) => {
            if (present.has(name)) return [];
            present.add(name);
            return [name];
          });
        },
      },
      skillDocument,
    );
    const catalog = await market.catalog('https://github.com/Acme/Garden.git');
    expect(catalog).toMatchObject({
      repository: 'acme/garden',
      commit,
      name: 'Garden',
      entries: [
        { name: 'Soil tools', available: true, description: 'Compost in confidence.' },
        { name: 'Unsafe path', available: false },
        { name: 'Foreign repository', available: false },
        { name: 'Planters', available: true },
      ],
    });
    const pin = { repository: catalog.repository, commit: catalog.commit, plugin: 'Soil tools' };
    const preview = await market.preview(pin);
    expect(preview.skills).toEqual([
      {
        name: 'soil',
        path: 'skills/soil/SKILL.md',
        description: 'Water the plants.',
        instructions: 'Check the soil.',
      },
    ]);
    expect(preview.unsupported).toEqual(
      expect.arrayContaining(['.mcp.json', 'hooks', 'skill support files']),
    );
    await expect(market.install('tenant-a', pin, ['other/path'])).rejects.toThrow(MarketplaceError);
    expect(stored.size).toBe(0);
    await expect(market.install('tenant-a', pin, ['skills/soil/SKILL.md'])).resolves.toEqual({
      installed: ['soil'],
      skipped: [],
    });
    await expect(market.install('tenant-a', pin, ['skills/soil/SKILL.md'])).resolves.toEqual({
      installed: [],
      skipped: ['soil'],
    });
    await expect(market.install('tenant-b', pin, ['skills/soil/SKILL.md'])).resolves.toEqual({
      installed: ['soil'],
      skipped: [],
    });
  });

  it('normalizes only public GitHub repository identifiers', () => {
    for (const input of [
      'https://example.com/acme/garden',
      'https://github.com@elsewhere.com/a/b',
      'https://github.com/acme/garden?x=10',
      'https://github.com/acme/garden/tree/main',
      'https://github.com/acme/..',
      'acme/garden%2F..',
    ]) {
      expect(() => marketplaceRepository(input)).toThrow(MarketplaceError);
    }
  });
});
