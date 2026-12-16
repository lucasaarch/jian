import {
  MarketplaceError,
  type MarketplaceReader,
  marketplaceRepository,
} from '#gateway/core/plugins/marketplace.js';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
const maxTreeBytes = 4_000_000;

function object(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

export class GitHubMarketplaceReader implements MarketplaceReader {
  constructor(private readonly request: Fetch = fetch) {}

  private async read(url: string, max: number, allowMissing = false) {
    try {
      const response = await this.request(url, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'Jian' },
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
      if (allowMissing && response.status === 404) return null;
      if (!response.ok || !response.body)
        throw new MarketplaceError('GitHub could not read this public repository.');
      const declared = Number(response.headers.get('content-length'));
      if (declared > max) {
        await response.body.cancel();
        throw new MarketplaceError('A GitHub marketplace file exceeds the size limit.');
      }
      const stream = response.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let contents = '';
      let length = 0;
      try {
        while (true) {
          const chunk = await stream.read();
          if (chunk.done) break;
          length += chunk.value.byteLength;
          if (length > max)
            throw new MarketplaceError('A GitHub marketplace file exceeds the size limit.');
          contents += decoder.decode(chunk.value, { stream: true });
        }
        return contents + decoder.decode();
      } finally {
        await stream.cancel().catch(() => {});
      }
    } catch (error) {
      if (error instanceof MarketplaceError) throw error;
      throw new MarketplaceError('GitHub could not read this public repository.');
    }
  }

  private async json(url: string, max: number) {
    const text = await this.read(url, max);
    try {
      return object(JSON.parse(text ?? ''));
    } catch {
      throw new MarketplaceError('GitHub returned invalid repository data.');
    }
  }

  private origin(repository: string) {
    return `https://api.github.com/repos/${marketplaceRepository(repository)}`;
  }

  async head(repository: string): Promise<string> {
    const origin = this.origin(repository);
    const repo = await this.json(origin, 64_000);
    if (repo.private !== false || typeof repo.default_branch !== 'string') {
      throw new MarketplaceError('The marketplace repository must be public.');
    }
    const head = await this.json(
      `${origin}/commits/${encodeURIComponent(repo.default_branch)}`,
      250_000,
    );
    if (typeof head.sha !== 'string' || !/^[0-9a-f]{40}$/.test(head.sha)) {
      throw new MarketplaceError('GitHub did not return an exact commit SHA.');
    }
    return head.sha;
  }

  text(
    repository: string,
    commit: string,
    path: string,
    byteLimit: number,
  ): Promise<string | null> {
    if (!/^[0-9a-f]{40}$/.test(commit))
      throw new MarketplaceError('Expected an exact GitHub commit SHA.');
    const segments = path.split('/');
    if (
      segments.some(
        (part) => !part || part === '.' || part === '..' || !/^[a-zA-Z0-9._-]+$/.test(part),
      )
    ) {
      throw new MarketplaceError('Invalid marketplace file path.');
    }
    return this.read(
      `https://raw.githubusercontent.com/${marketplaceRepository(repository)}/${commit}/${segments.map(encodeURIComponent).join('/')}`,
      byteLimit,
      true,
    );
  }

  async files(repository: string, commit: string) {
    if (!/^[0-9a-f]{40}$/.test(commit))
      throw new MarketplaceError('Expected an exact GitHub commit SHA.');
    const tree = await this.json(
      `${this.origin(repository)}/git/trees/${commit}?recursive=1`,
      maxTreeBytes,
    );
    if (tree.truncated !== false || !Array.isArray(tree.tree)) {
      throw new MarketplaceError('GitHub did not return a complete marketplace file list.');
    }
    return tree.tree.flatMap((item: unknown) => {
      const file = object(item);
      // Git symlinks, submodules and executables are not SKILL.md inputs.
      if (
        file.type !== 'blob' ||
        file.mode !== '100644' ||
        typeof file.path !== 'string' ||
        typeof file.size !== 'number' ||
        !Number.isSafeInteger(file.size) ||
        file.size < 0
      )
        return [];
      return [{ path: file.path, size: file.size }];
    });
  }
}
