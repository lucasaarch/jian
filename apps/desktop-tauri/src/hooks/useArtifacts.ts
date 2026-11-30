import type { ArtifactDetail } from '@jian/protocol';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Theme } from '../lib/artifactDocument';
import { isPictured, previewOf } from '../lib/artifactPreview';
import {
  createArtifactFolder,
  deleteArtifact,
  deleteArtifactFolder,
  duplicateArtifact,
  listArtifactFolders,
  listArtifacts,
  listArtifactVersions,
  readArtifact,
  renameArtifactFolder,
  updateArtifact,
} from '../platform/artifactsApi';
import { keys, messageOf } from './threadKeys';

/** An artifact as one of its versions is: the latest, unless one is named. */
export const useArtifact = (gatewayUrl: string, id: string | null, version: number | null) =>
  useQuery({
    queryKey: keys.artifact(gatewayUrl, id ?? '', version),
    queryFn: () => readArtifact(gatewayUrl, id ?? '', version),
    enabled: id !== null,
    // Going from one version to another, the one on the screen stays until the other is there.
    placeholderData: (before) => (before?.artifact.id === id ? before : undefined),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

export const useArtifactVersions = (gatewayUrl: string, id: string) =>
  useQuery({
    queryKey: [...keys.artifacts(gatewayUrl), id, 'versions'],
    queryFn: async () => (await listArtifactVersions(gatewayUrl, id)).items,
    staleTime: Number.POSITIVE_INFINITY,
  }).data;

/**
 * A picture of an artifact as it is now. A version never changes, so it is drawn once.
 * shortcut: once each time the app is open; keep them on the disk if there come to be hundreds.
 */
export const useArtifactPicture = (
  gatewayUrl: string,
  detail: ArtifactDetail | undefined,
  theme: Theme,
) => {
  const { artifact, version } = detail ?? {};
  const kind = artifact?.kind ?? '';
  // A page and slides are as they were written, whatever the panel's theme is.
  const shown = kind === 'html' || kind === 'deck' ? 'light' : theme;
  return useQuery({
    queryKey: ['gateway', gatewayUrl, 'pictures', artifact?.id, version?.version, shown],
    queryFn: () => previewOf(gatewayUrl, kind, version?.content ?? '', shown),
    enabled: detail !== undefined && isPictured(kind),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    retry: false,
  }).data;
};

export const useArtifactFolders = (gatewayUrl: string) =>
  useQuery({
    queryKey: [...keys.artifacts(gatewayUrl), 'folders'],
    queryFn: async () => (await listArtifactFolders(gatewayUrl)).items,
    staleTime: Number.POSITIVE_INFINITY,
  }).data;

/** What can be done to the folders, which everyone of the workspace has the same. */
export function useFolderActions(gatewayUrl: string) {
  const client = useQueryClient();
  const onError = (error: unknown) => {
    toast.error(messageOf(error));
  };
  const onSuccess = () => client.invalidateQueries({ queryKey: keys.artifacts(gatewayUrl) });
  const create = useMutation({
    mutationFn: (name: string) => createArtifactFolder(gatewayUrl, name),
    onSuccess,
    onError,
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      renameArtifactFolder(gatewayUrl, id, name),
    onSuccess,
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteArtifactFolder(gatewayUrl, id),
    onSuccess,
    onError,
  });
  return { create, rename, remove };
}

/** Every artifact the person sees, the newest first, as they look for one. */
export const useArtifactList = (
  gatewayUrl: string,
  search: {
    query: string;
    kind: string | null;
    pinned: boolean;
    folder: string | null | undefined;
  },
) =>
  useInfiniteQuery({
    queryKey: [...keys.artifacts(gatewayUrl), 'list', search],
    queryFn: ({ pageParam }) => listArtifacts(gatewayUrl, { ...search, cursor: pageParam }),
    initialPageParam: null as string | null,
    getNextPageParam: ({ nextCursor }) => nextCursor,
    placeholderData: keepPreviousData,
  });

/** What can be done to an artifact from wherever it is shown. */
export function useArtifactActions(gatewayUrl: string) {
  const client = useQueryClient();
  const onError = (error: unknown) => {
    toast.error(messageOf(error));
  };
  const onSuccess = () => client.invalidateQueries({ queryKey: keys.artifacts(gatewayUrl) });
  const update = useMutation({
    mutationFn: ({
      id,
      ...changes
    }: {
      id: string;
      title?: string;
      pinned?: boolean;
      folderId?: string;
    }) => updateArtifact(gatewayUrl, id, changes),
    onSuccess,
    onError,
  });
  const duplicate = useMutation({
    mutationFn: (id: string) => duplicateArtifact(gatewayUrl, id),
    onSuccess,
    onError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => deleteArtifact(gatewayUrl, id),
    onSuccess,
    onError,
  });

  return { update, duplicate, remove };
}
