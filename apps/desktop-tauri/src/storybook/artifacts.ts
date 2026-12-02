import type { ArtifactDetail, ArtifactFolderView, ArtifactView } from '@jian/protocol';
import { expect, mocked, waitFor } from 'storybook/test';
import * as api from '../platform/artifactsApi';

/** A dialog that is closing still holds the page: nothing under it takes a click until it is gone. */
export const clickable = (target: Element) =>
  waitFor(() => {
    for (let part: Element | null = target; part; part = part.parentElement)
      expect(getComputedStyle(part).pointerEvents).not.toBe('none');
  });

/** The stories' own server has the page artifacts are drawn in, where a gateway would. */
export const FRAMES = window.location.origin;

export const artifact = (extra: Partial<ArtifactView> = {}): ArtifactView => ({
  id: 'art-1',
  kind: 'markdown',
  title: 'Launch plan',
  folderId: null,
  pinned: false,
  threadId: 'thread-synthetic',
  projectId: null,
  createdBy: { kind: 'agent', id: 'agent-synthetic-1' },
  version: 1,
  ownerId: 'owner-synthetic',
  visibility: 'owner',
  hasPassword: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  ...extra,
});

export const detail = (view: ArtifactView, version: number, content: string): ArtifactDetail => ({
  artifact: view,
  version: {
    artifactId: view.id,
    version,
    content,
    tweaks: null,
    author: view.createdBy,
    createdAt: view.createdAt,
  },
});

/** One of each kind, as an agent would write it. */
export const sources: Record<string, string> = {
  html: '<!doctype html><style>body{margin:0;height:100vh;display:grid;place-items:center;background:linear-gradient(135deg,#0b1020,#2a4bd8);color:#fff;font:700 120px system-ui}</style>Jian',
  markdown:
    '# Launch plan\n\nWhat is **left**:\n\n- the page\n- the post\n\n> Nothing goes out on a Friday.',
  sheet: 'Service,Hours,Total\nEC2,720,=B2*0.1\nRDS,720,=B3*0.2\nTotal,,=SUM(C2:C3)',
  deck: JSON.stringify({
    slides: [
      '<div style="height:100%;display:grid;place-items:center;background:#f3e9d2;font-size:120px">Pitch</div>',
    ],
  }),
  mermaid: 'graph LR\n A[Message] --> B{Asked?} --> C[Answer]',
  diagram: JSON.stringify({
    nodes: [{ id: 'Panel' }, { id: 'Gateway' }, { id: 'Store' }],
    edges: [
      { from: 'Panel', to: 'Gateway' },
      { from: 'Gateway', to: 'Store' },
    ],
  }),
};

/** A gateway with these artifacts in it. */
export function mockArtifacts(
  items: ArtifactView[],
  content: string | ((item: ArtifactView) => string) = '# Launch plan',
  names: string[] = [],
) {
  const written = (item: ArtifactView) => (typeof content === 'string' ? content : content(item));
  mocked(api.listArtifacts).mockImplementation(async (_url, { query, kind, pinned, folder }) => ({
    items: items.filter(
      (item) =>
        item.title.toLowerCase().includes(query.toLowerCase()) &&
        (!kind || item.kind === kind) &&
        (!pinned || item.pinned) &&
        (folder === undefined || item.folderId === folder),
    ),
    nextCursor: null,
  }));
  mocked(api.readArtifact).mockImplementation(async (_url, id, version) => {
    const found = items.find((item) => item.id === id);
    if (!found) throw new Error('there is no such artifact');
    const number = version ?? found.version;
    const text = written(found);
    return detail(found, number, found.version > 1 ? `${text}\n\nDraft ${number}.` : text);
  });
  mocked(api.listArtifactVersions).mockImplementation(async (_url, id) => ({
    items: Array.from({ length: items.find((item) => item.id === id)?.version ?? 0 }, (_, at) => ({
      version: at + 1,
      author: { kind: 'agent', id: 'agent-synthetic-1' },
      chars: 10,
      createdAt: '2026-01-01T00:00:00Z',
    })),
  }));
  mocked(api.updateArtifact).mockImplementation(async (_url, id, changes) => {
    const at = items.findIndex((item) => item.id === id);
    const changed = {
      ...artifact(items[at]),
      title: changes.title ?? items[at]?.title ?? '',
      pinned: changes.pinned ?? items[at]?.pinned ?? false,
      folderId:
        changes.folderId === undefined ? (items[at]?.folderId ?? null) : changes.folderId || null,
    };
    items[at] = changed;
    return changed;
  });
  mocked(api.deleteArtifact).mockImplementation(async (_url, id) => {
    items.splice(
      items.findIndex((item) => item.id === id),
      1,
    );
    return null;
  });
  mocked(api.duplicateArtifact).mockImplementation(async (_url, id) => {
    const copy = artifact({ ...items.find((item) => item.id === id), id: 'art-copy' });
    items.push(copy);
    return detail(copy, 1, written(copy));
  });
  const folders: ArtifactFolderView[] = names.map((name, at) => ({
    id: `folder-${at + 1}`,
    name,
    createdBy: 'owner-synthetic',
    createdAt: '2026-01-01T00:00:00Z',
  }));
  mocked(api.listArtifactFolders).mockImplementation(async () => ({ items: [...folders] }));
  mocked(api.createArtifactFolder).mockImplementation(async (_url, name) => {
    const made = {
      id: `folder-${folders.length + 1}`,
      name,
      createdBy: 'owner-synthetic',
      createdAt: '2026-01-01T00:00:00Z',
    };
    folders.push(made);
    return made;
  });
  mocked(api.renameArtifactFolder).mockImplementation(async (_url, id, name) => {
    const found = folders.find((one) => one.id === id);
    if (!found) throw new Error('there is no such folder');
    folders[folders.indexOf(found)] = { ...found, name };
    return { ...found, name };
  });
  mocked(api.deleteArtifactFolder).mockImplementation(async (_url, id) => {
    folders.splice(
      folders.findIndex((one) => one.id === id),
      1,
    );
    items.forEach((item, at) => {
      if (item.folderId === id) items[at] = { ...item, folderId: null };
    });
    return null;
  });
  return api;
}
