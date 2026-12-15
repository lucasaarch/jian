import { describe, expect, it } from 'vitest';
import { MarketplaceError } from '../../../src/core/plugins/marketplace.js';
import { GitHubMarketplaceReader } from '../../../src/platform/plugins/github-marketplace-reader.js';

const sha = 'a'.repeat(40);

describe('GitHub marketplace reader', () => {
  it('reads only from GitHub, disallows redirects, and does not read symlinks or executables', async () => {
    const urls: URL[] = [];
    const reader = new GitHubMarketplaceReader(async (url, options) => {
      const target = new URL(url);
      urls.push(target);
      expect(options?.redirect).toBe('error');
      if (target.pathname === '/repos/acme/garden')
        return Response.json({ private: false, default_branch: 'main' });
      if (target.pathname.endsWith('/commits/main')) return Response.json({ sha });
      if (target.pathname.endsWith(`/git/trees/${sha}`))
        return Response.json({
          truncated: false,
          tree: [
            { type: 'blob', mode: '100644', path: 'soil/SKILL.md', size: 11 },
            { type: 'blob', mode: '120000', path: 'other/SKILL.md', size: 22 },
            { type: 'blob', mode: '100755', path: 'another/SKILL.md', size: 33 },
            { type: 'commit', mode: '160000', path: 'submodule', size: 44 },
          ],
        });
      if (target.pathname.endsWith('/soil/SKILL.md')) return new Response('soil content');
      return new Response(null, { status: 404 });
    });
    expect(await reader.head('acme/garden')).toBe(sha);
    expect(await reader.files('acme/garden', sha)).toEqual([{ path: 'soil/SKILL.md', size: 11 }]);
    expect(await reader.text('acme/garden', sha, 'soil/SKILL.md', 30)).toBe('soil content');
    await expect(reader.text('acme/garden', sha, 'soil/SKILL.md', 5)).rejects.toThrow(
      MarketplaceError,
    );
    expect(() => reader.text('acme/garden', sha, '../SKILL.md', 30)).toThrow(MarketplaceError);
    expect(urls.map((url) => url.hostname)).toEqual([
      'api.github.com',
      'api.github.com',
      'api.github.com',
      'raw.githubusercontent.com',
      'raw.githubusercontent.com',
    ]);
  });
});
