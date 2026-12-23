import type { Client } from './params';
import { result } from './result';
import type {
  ArtifactFolder,
  ArtifactFolders,
  DeckExport,
  DeckExportQuery,
  DeckSlidesEdit,
  ProfileArtifact,
  SessionArtifact,
  SessionArtifactVersion,
} from './types';

// Match the Inspector's editing interface. The gateway resolves the origin even for a deleted author.
export const libraryCalls = (client: Client) => ({
  detail: (artifactId: string) =>
    result(client.GET('/v1/session-artifacts/{artifactId}', { params: { path: { artifactId } } })),
  profileArtifacts: (
    _profileId: string,
    wanted: {
      author?: string;
      q?: string;
      type?: SessionArtifact['type'];
      before?: string;
      folder?: string;
      project?: string;
      pinned?: 'true' | 'false';
      limit?: number;
    } = {},
    signal?: AbortSignal,
  ): Promise<{ items: ProfileArtifact[]; nextCursor: string | null }> =>
    result(
      client.GET('/v1/session-artifacts', {
        params: { query: wanted },
        signal,
      }),
    ),
  updateSessionArtifact: (
    _profileId: string,
    _sessionId: string,
    artifactId: string,
    change: { title?: string; pinned?: boolean; folderId?: string | null },
  ): Promise<SessionArtifact> =>
    result(
      client.PATCH('/v1/session-artifacts/{artifactId}', {
        params: { path: { artifactId } },
        body: change,
      }),
    ),
  duplicateSessionArtifact: (
    _profileId: string,
    _sessionId: string,
    artifactId: string,
  ): Promise<SessionArtifact> =>
    result(
      client.POST('/v1/session-artifacts/{artifactId}/duplicate', {
        params: { path: { artifactId } },
      }),
    ),
  artifactFolders: (_profileId: string): Promise<ArtifactFolders> =>
    result(client.GET('/v1/artifact-folders')),
  createArtifactFolder: (_profileId: string, name: string): Promise<ArtifactFolder> =>
    result(
      client.POST('/v1/artifact-folders', {
        body: { name },
      }),
    ),
  renameArtifactFolder: (
    _profileId: string,
    folderId: string,
    name: string,
  ): Promise<ArtifactFolder> =>
    result(
      client.PATCH('/v1/artifact-folders/{folderId}', {
        params: { path: { folderId } },
        body: { name },
      }),
    ),
  deleteArtifactFolder: (_profileId: string, folderId: string) =>
    result(
      client.DELETE('/v1/artifact-folders/{folderId}', {
        params: { path: { folderId } },
      }),
    ),
  deleteSessionArtifact: (_profileId: string, _sessionId: string, artifactId: string) =>
    result(
      client.DELETE('/v1/session-artifacts/{artifactId}', {
        params: { path: { artifactId } },
      }),
    ),
  sessionArtifactVersion: (
    _profileId: string,
    _sessionId: string,
    artifactId: string,
    version: number,
  ): Promise<SessionArtifactVersion> =>
    result(
      client.GET('/v1/session-artifacts/{artifactId}/versions/{version}', {
        params: { path: { artifactId, version } },
      }),
    ),
  exportSessionArtifact: (
    _profileId: string,
    _sessionId: string,
    artifactId: string,
    version: number,
    wanted: DeckExportQuery,
  ): Promise<DeckExport> =>
    result(
      client.GET('/v1/session-artifacts/{artifactId}/versions/{version}/export', {
        params: { path: { artifactId, version }, query: wanted },
      }),
    ),
  setSessionArtifactVisibility: (
    _profileId: string,
    _sessionId: string,
    artifactId: string,
    visibility: SessionArtifact['visibility'],
  ): Promise<SessionArtifact> =>
    result(
      client.PATCH('/v1/session-artifacts/{artifactId}', {
        params: { path: { artifactId } },
        body: { visibility },
      }),
    ),
  setSessionArtifactPassword: (
    _profileId: string,
    _sessionId: string,
    artifactId: string,
    password: string | null,
  ): Promise<SessionArtifact> =>
    result(
      client.PATCH('/v1/session-artifacts/{artifactId}', {
        params: { path: { artifactId } },
        body: { password },
      }),
    ),
  editSessionArtifact: (
    _profileId: string,
    _sessionId: string,
    artifactId: string,
    edit: { version: number; content: string; slide?: number; editKey?: string },
  ): Promise<SessionArtifact> =>
    result(
      client.POST('/v1/session-artifacts/{artifactId}/versions', {
        params: { path: { artifactId } },
        body: edit,
      }),
    ),
  editDeckSlides: (
    _profileId: string,
    _sessionId: string,
    artifactId: string,
    change: DeckSlidesEdit,
  ): Promise<SessionArtifact> =>
    result(
      client.POST('/v1/session-artifacts/{artifactId}/slides', {
        params: { path: { artifactId } },
        body: change,
      }),
    ),
});
