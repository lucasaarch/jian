'use client';

import { useQueryClient } from '@tanstack/react-query';
import type { ArtifactsApi } from '../../components/sessions/artifacts/use-artifacts';
import type { GatewayApi, SessionArtifact } from '../../lib/api';
import { keys } from '../../lib/query/keys';
import { index as libraryIndex } from '../library/directory';

/** What keeping Artifacts asks of the gateway: renaming, pinning, moving, copying, deleting. */
export type ArtifactKeepingApi = Pick<
  GatewayApi,
  | 'deleteSessionArtifact'
  | 'updateSessionArtifact'
  | 'duplicateSessionArtifact'
  | 'createArtifactFolder'
  | 'renameArtifactFolder'
  | 'deleteArtifactFolder'
>;

/** What the page asks of the gateway: what one open Artifact does, the lists, and their keeping. */
export type ArtifactsPageApi = ArtifactsApi &
  ArtifactKeepingApi &
  Pick<GatewayApi, 'profileArtifacts' | 'artifactFolders'> &
  // Fix on one that failed asks in its conversation; without it, there is no Fix.
  Partial<Pick<GatewayApi, 'send'>>;

/**
 * What the owner does to keep the page, and the Inspector's cards: each asks the gateway, then
 * reads again every list the change shows in. That is every reading of the page and its
 * folders, whose counts move with it, and the conversation's own list, which the Inspector
 * draws. Each throws what the gateway refused with, as when a paired phone asks.
 */
export function useArtifactKeeping(api: ArtifactKeepingApi, profileId: string) {
  const client = useQueryClient();
  const again = (sessionId?: string) =>
    Promise.all([
      libraryIndex.invalidateQueries({ queryKey: [profileId, 'artifacts'] }),
      client.invalidateQueries({ queryKey: keys.profileArtifacts(profileId) }),
      client.invalidateQueries({ queryKey: keys.artifactFolders(profileId) }),
      ...(sessionId
        ? [
            client.invalidateQueries({
              queryKey: keys.sessionArtifacts(profileId, sessionId),
              exact: true,
            }),
          ]
        : []),
    ]);

  return {
    /** Its name, its pin, or its folder (`null` for where it started); no version is made. */
    change: async (
      artifact: SessionArtifact,
      to: { title?: string; pinned?: boolean; folderId?: string | null },
    ) => {
      await api.updateSessionArtifact(profileId, artifact.sessionId, artifact.id, to);
      await again(artifact.sessionId);
    },
    duplicate: async (artifact: SessionArtifact) => {
      await api.duplicateSessionArtifact(profileId, artifact.sessionId, artifact.id);
      await again(artifact.sessionId);
    },
    /** For good, with every version it had. */
    remove: async (artifact: SessionArtifact) => {
      await api.deleteSessionArtifact(profileId, artifact.sessionId, artifact.id);
      await again(artifact.sessionId);
    },
    createFolder: async (name: string) => {
      const folder = await api.createArtifactFolder(profileId, name);
      await again();
      return folder;
    },
    renameFolder: async (folderId: string, name: string) => {
      await api.renameArtifactFolder(profileId, folderId, name);
      await again();
    },
    /** The folder alone: what it held goes back where it started. */
    deleteFolder: async (folderId: string) => {
      await api.deleteArtifactFolder(profileId, folderId);
      await again();
    },
  };
}

export type ArtifactKeeping = ReturnType<typeof useArtifactKeeping>;
