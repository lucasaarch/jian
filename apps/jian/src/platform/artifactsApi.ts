import type {
  ArtifactDetail,
  ArtifactFoldersList,
  ArtifactFolderView,
  ArtifactsPage,
  ArtifactVersionsList,
  ArtifactView,
  UpdateArtifactRequest,
} from '@jian/protocol';
import { authHeaders, GatewayError, request } from './gatewayApi';

const artifact = (id: string) => `/v1/artifacts/${encodeURIComponent(id)}`;

export const listArtifacts = (
  gatewayUrl: string,
  search: {
    query: string;
    kind: string | null;
    pinned: boolean;
    /** Those in it; in none, when it is null; wherever they are, when it is not said. */
    folder: string | null | undefined;
    cursor: string | null;
  },
): Promise<ArtifactsPage> => {
  const query = new URLSearchParams({ limit: '60' });
  if (search.query) query.set('q', search.query);
  if (search.kind) query.set('kind', search.kind);
  if (search.pinned) query.set('pinned', 'true');
  if (search.folder) query.set('folderId', search.folder);
  if (search.folder === null) query.set('unfiled', 'true');
  if (search.cursor) query.set('cursor', search.cursor);
  return request(gatewayUrl, `/v1/artifacts?${query}`);
};

/** An artifact with the content of a version: the latest, unless one is named. */
export const readArtifact = (
  gatewayUrl: string,
  id: string,
  version: number | null,
): Promise<ArtifactDetail> =>
  request(gatewayUrl, `${artifact(id)}${version === null ? '' : `?version=${version}`}`);

export const listArtifactVersions = (
  gatewayUrl: string,
  id: string,
): Promise<ArtifactVersionsList> => request(gatewayUrl, `${artifact(id)}/versions`);

export const updateArtifact = (
  gatewayUrl: string,
  id: string,
  changes: Partial<UpdateArtifactRequest>,
): Promise<ArtifactView> =>
  request(gatewayUrl, artifact(id), {
    method: 'PATCH',
    body: JSON.stringify({ title: null, pinned: null, folderId: null, ...changes }),
  });

export const deleteArtifact = (gatewayUrl: string, id: string): Promise<unknown> =>
  request(gatewayUrl, artifact(id), { method: 'DELETE' });

export const duplicateArtifact = (gatewayUrl: string, id: string): Promise<ArtifactDetail> =>
  request(gatewayUrl, `${artifact(id)}/duplicate`, { method: 'POST', body: '{}' });

const folder = (id: string) => `/v1/artifact-folders/${encodeURIComponent(id)}`;

export const listArtifactFolders = (gatewayUrl: string): Promise<ArtifactFoldersList> =>
  request(gatewayUrl, '/v1/artifact-folders');

export const createArtifactFolder = (
  gatewayUrl: string,
  name: string,
): Promise<ArtifactFolderView> =>
  request(gatewayUrl, '/v1/artifact-folders', { method: 'POST', body: JSON.stringify({ name }) });

export const renameArtifactFolder = (
  gatewayUrl: string,
  id: string,
  name: string,
): Promise<ArtifactFolderView> =>
  request(gatewayUrl, folder(id), { method: 'PATCH', body: JSON.stringify({ name }) });

/** What is in it stays, in no folder. */
export const deleteArtifactFolder = (gatewayUrl: string, id: string): Promise<unknown> =>
  request(gatewayUrl, folder(id), { method: 'DELETE' });

/** A version of it, as one of the files the gateway makes of its kind. */
export async function exportArtifact(
  gatewayUrl: string,
  id: string,
  version: number,
  file: string,
): Promise<Blob> {
  const query = new URLSearchParams({ format: file, version: String(version) });
  const response = await fetch(new URL(`${artifact(id)}/export?${query}`, gatewayUrl), {
    cache: 'no-store',
    headers: authHeaders(),
  });
  if (!response.ok) {
    const said: unknown = await response.json().catch(() => null);
    throw new GatewayError(
      Object(said).message ?? `The gateway returned HTTP ${response.status}.`,
      response.status,
    );
  }
  return response.blob();
}

/** The empty page an artifact is drawn in. */
export const framePage = (gatewayUrl: string) =>
  new URL('/v1/artifact-frame.html', gatewayUrl).href;
