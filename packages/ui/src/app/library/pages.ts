import { useQueries } from '@tanstack/react-query';
import type { ProfileArtifact } from '../../lib/api';
import { GatewayAnswer } from '../../lib/api/result';
import { index, type Source, storageKey } from './directory';

type Filter = Parameters<Source['library']['profileArtifacts']>[1];
const batch = 30;
type Row = { source: Source; item: ProfileArtifact; offline: boolean };

function saved(source: Source): ProfileArtifact[] {
  if (source.state !== 'offline') return [];
  try {
    return JSON.parse(localStorage.getItem(storageKey(source.id)) ?? '[]');
  } catch {
    return [];
  }
}
function remember(source: Source, items: ProfileArtifact[]) {
  if (source.connection.host !== 'desktop') return;
  try {
    localStorage.setItem(
      storageKey(source.id),
      JSON.stringify(
        items
          .slice(0, 300)
          .map(
            ({
              id,
              title,
              type,
              pinned,
              updatedAt,
              authorName,
              authorId,
              projectId,
              folderId,
            }) => ({
              id,
              title,
              type,
              pinned,
              updatedAt,
              authorName,
              authorId,
              projectId,
              folderId,
            }),
          ),
      ),
    );
  } catch {}
}

function mergePages(rows: Row[], size: number) {
  const unique = new Map<string, Row>();
  for (const row of rows) unique.set(JSON.stringify([row.source.id, row.item.id]), row);
  return [...unique.values()]
    .sort(
      (a, b) =>
        b.item.updatedAt.localeCompare(a.item.updatedAt) ||
        b.item.id.localeCompare(a.item.id) ||
        a.source.id.localeCompare(b.source.id),
    )
    .slice(0, size);
}

// Each gateway's first N results suffice to determine the global first N. When
// growing the window, reuse previous pages and advance each independent cursor.
export function usePages(sources: Source[], filter: Filter, page: number) {
  const count = batch * page;
  const reads = useQueries(
    {
      queries: sources.map((source) => ({
        queryKey: [source.id, 'artifacts', 'window', filter, page],
        networkMode: 'always' as const,
        enabled: source.available,
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const items: ProfileArtifact[] = [];
          let before: string | undefined;
          try {
            for (let i = 0; i < page; i++) {
              const cursor = before;
              const key = [source.id, 'artifacts', 'chunk', filter, cursor];
              const data = await index.fetchQuery({
                queryKey: key,
                staleTime: 20000,
                queryFn: () =>
                  source.library.profileArtifacts(
                    source.id,
                    { ...filter, ...(cursor ? { before: cursor } : {}) },
                    signal,
                  ),
              });
              signal.throwIfAborted();
              items.push(...data.items);
              before = data.nextCursor ?? undefined;
              if (!before) break;
            }
            if (
              !filter?.q &&
              !filter?.type &&
              !filter?.folder &&
              !filter?.project &&
              !filter?.author
            ) {
              const key = [source.id, 'recent', filter?.pinned];
              index.setQueryData(key, items);
              remember(source, [
                ...(index.getQueryData<ProfileArtifact[]>([source.id, 'recent', 'true']) ?? []),
                ...(index.getQueryData<ProfileArtifact[]>([source.id, 'recent', 'false']) ?? []),
              ]);
            }
            return { items, more: !!before };
          } catch (error) {
            if (error instanceof GatewayAnswer && error.status === 401)
              localStorage.removeItem(storageKey(source.id));
            throw error;
          }
        },
        refetchInterval: 30000,
      })),
    },
    index,
  );
  const rows = sources.flatMap((source, i) => {
    const offline = !source.available;
    const items = offline
      ? saved(source).filter(
          (item) =>
            String(item.pinned) === filter?.pinned &&
            (!filter?.q || item.title.toLowerCase().includes(filter.q.toLowerCase())) &&
            (!filter?.author || filter.author === item.authorId) &&
            (!filter?.type || filter.type === item.type) &&
            (!filter?.folder || filter.folder === item.folderId) &&
            (!filter?.project || (filter.project === (item.projectId ?? 'none') && !item.folderId)),
        )
      : reads[i]?.isError
        ? []
        : (reads[i]?.data?.items ?? []);
    return items.map((item) => ({ item, source, offline }));
  });
  return {
    rows: mergePages(rows, count),
    more:
      rows.length > count ||
      reads.some((r, i) => sources[i]?.available && !r.isError && r.data?.more),
    loading: reads.some((r) => r.isLoading),
    failed: sources.filter((s, i) => !s.available || reads[i]?.isError),
  };
}
