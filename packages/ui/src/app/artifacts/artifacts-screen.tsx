'use client';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { FolderPlus, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ArtifactFrameOrigin } from '../../components/sessions/artifacts/artifact-frame';
import { ArtifactView } from '../../components/sessions/artifacts/artifact-view';
import { TYPE_FILTERS } from '../../components/sessions/artifacts/source';
import {
  Action,
  FilterSelect,
  Overlay,
  OverlayActions,
  PageBody,
  PageHeading,
  PageToolbar,
  SearchField,
  SectionHeading,
  surfaceCard,
} from '../../kit';
import type { ProfileArtifact, SessionArtifact } from '../../lib/api';
import { agentPath } from '../../lib/navigation';
import { panelApi } from '../../lib/query/client';
import { keys } from '../../lib/query/keys';
import { useCrew } from '../../lib/stores/crew';
import { draftKey, useDrafts } from '../../lib/stores/drafts';
import { useLastProfile } from '../../lib/stores/last-profile';
import { useUsage } from '../../lib/usage';
import { useRouter } from '../../platform/navigation';
import { index, type Source, useDirectory } from '../library/directory';
import { usePages } from '../library/pages';
import { ArtifactCard } from './artifact-card';
import { attempt, useArtifactDialogs } from './artifact-dialogs';
import { ArtifactFolders } from './artifact-folders';
import { ArtifactStarters } from './artifact-starters';
import { ArtifactsGridSkeleton, CARD_COLUMNS } from './artifacts-grid';
import { ALL, EVERYTHING, placeProject, placeQuery, placesOf } from './folders';
import { useArtifactKeeping } from './use-profile-artifacts';

const root = '/artifacts';
const initial = { typed: '', gateway: '', author: '', place: ALL, type: '', recent: 1, pinned: 1 };
const viewKey = ['view', 'artifacts'];
export function Library() {
  useUsage('artifacts_page');
  const { sources, open, active } = useDirectory();
  const client = useQueryClient();
  const [state, set] = useState(() => index.getQueryData<typeof initial>(viewKey) ?? initial);
  const change = (patch: Partial<typeof initial>) =>
    set((s) => ({ ...s, recent: 1, pinned: 1, ...patch }));
  const { typed, gateway, author, type } = state;
  const [q, search] = useState(typed.trim());
  // Chat edits can change the ordering while the library is closed. Keep the
  // visible window for navigation, but revalidate its cursors on return.
  useEffect(
    () => () => {
      index.removeQueries({
        predicate: ({ queryKey }) => queryKey[1] === 'artifacts' && queryKey[2] === 'chunk',
      });
    },
    [],
  );
  useEffect(() => {
    index.setQueryData(viewKey, state);
    const timer = setTimeout(() => search(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [state, typed]);
  const profiles = useQueries(
    {
      queries: sources.map((s) => ({
        queryKey: [s.id, 'authors'],
        queryFn: () => s.api.profiles(),
        enabled: s.available,
      })),
    },
    index,
  );
  const agents = sources.flatMap((source, i) =>
    source.available ? (profiles[i]?.data ?? []).map((agent) => ({ source, agent })) : [],
  );
  const chosen =
    sources.find((s) => s.id === gateway) ?? (sources.length === 1 ? sources[0] : undefined);
  const folders = useQueries(
    {
      queries: sources.map((s) => ({
        queryKey: [s.id, 'artifacts', 'folders'],
        queryFn: () => s.library.artifactFolders(s.id),
        enabled: s.available,
      })),
    },
    index,
  );
  const folderData = (s: Source) => folders[sources.indexOf(s)]?.data;
  const places = placesOf(chosen ? folderData(chosen) : undefined);
  const place = places.find((p) => p.key === state.place) ?? EVERYTHING;
  const filter = {
    ...(q ? { q } : {}),
    ...(type ? { type: type as SessionArtifact['type'] } : {}),
    ...(author ? { author } : {}),
    ...placeQuery(place),
  };
  const scope = chosen ? [chosen] : sources;
  const pinned = usePages(scope, { ...filter, pinned: 'true' }, state.pinned);
  const recent = usePages(scope, { ...filter, pinned: 'false' }, state.recent);
  const [editing, edit] = useState('');
  const target = editing ? sources.find((s) => s.id === editing) : (chosen ?? sources[0]);
  const keeping = useArtifactKeeping(target?.library ?? panelApi().library, target?.id ?? '');
  const { name, doom, dialogs } = useArtifactDialogs(keeping, (folder) =>
    change({ gateway: target?.id ?? '', place: `folder:${folder.id}` }),
  );
  const [create, start] = useState(false);
  const [prompt, pick] = useState('');
  const [sharing, share] = useState<{ source: Source; item: ProfileArtifact }>();
  const [busy, wait] = useState(false);
  const preferred = useLastProfile((s) => s.profileId);
  const [adding, add] = useState(false);
  const begin = async (source: Source, id: string) => {
    wait(true);
    await attempt(async () => {
      const projectId = placeProject(place);
      const session = await source.api.createGatewaySession(
        id,
        sharing ? { artifactId: sharing.item.id } : projectId ? { projectId } : {},
      );
      useDrafts
        .getState()
        .begin(
          draftKey(id, session.id),
          sharing ? `Read Artifact ${sharing.item.id} before editing it. ` : prompt,
        );
      if (sharing) useCrew.getState().showArtifactIn(session.id, sharing.item.id);
      if (active === source.id) void client.invalidateQueries({ queryKey: keys.sessions(id) });
      open(source.id, agentPath(id, `sessions/${session.id}`));
    });
    wait(false);
  };
  const group = (label: string, result: typeof pinned, key: 'pinned' | 'recent') =>
    result.rows.length > 0 && (
      <section className="grid min-w-0 gap-3">
        <SectionHeading title={label} />
        <ul
          aria-label={key === 'recent' ? 'Artifacts' : 'Pinned artifacts'}
          className={CARD_COLUMNS.page}
        >
          {result.rows.map(({ source: s, item, offline }) => {
            const id = JSON.stringify([s.id, item.id]);
            const by =
              agents.find((a) => a.source === s && a.agent.id === item.authorId)?.agent.name ??
              item.authorName ??
              'Deleted agent';
            if (offline)
              return (
                <li
                  key={id}
                  className={`${surfaceCard} grid content-center gap-1 p-4 text-sm text-muted`}
                >
                  <span className="truncate">{item.title}</span>
                  <span>
                    {by} · {s.name} · Offline
                  </span>
                </li>
              );
            const api = s.library;
            const refresh = () => index.invalidateQueries({ queryKey: [s.id, 'artifacts'] });
            const update = (patch: { pinned?: boolean; folderId?: string | null }) =>
              attempt(async () => {
                await api.updateSessionArtifact(s.id, item.sessionId, item.id, patch);
                await refresh();
              });
            return (
              <ArtifactFrameOrigin.Provider key={id} value={s.connection.origin}>
                <ArtifactCard
                  api={api}
                  profileId={`library:${s.id}`}
                  artifact={item}
                  byline={`${by} · ${s.name}`}
                  origin={s.connection.publicOrigin ?? s.connection.origin}
                  onOpen={() => open(s.id, `${root}/${encodeURIComponent(s.id)}/${item.id}`)}
                  tools={{
                    rename: () => {
                      edit(s.id);
                      name({ kind: 'artifact', artifact: item });
                    },
                    duplicate: () =>
                      void attempt(async () => {
                        await api.duplicateSessionArtifact(s.id, item.sessionId, item.id);
                        await refresh();
                      }),
                    delete: () => {
                      edit(s.id);
                      doom({ artifact: item });
                    },
                    keeping: {
                      pinned: item.pinned,
                      pin: () => void update({ pinned: !item.pinned }),
                      folderId: item.folderId,
                      folders: folderData(s)?.folders ?? [],
                      home: 'Original location',
                      go:
                        item.sessionDeleted || !item.authorId
                          ? undefined
                          : () => {
                              useCrew.getState().showArtifactIn(item.sessionId, item.id);
                              open(
                                s.id,
                                agentPath(item.authorId ?? '', `sessions/${item.sessionId}`),
                              );
                            },
                      collaborate: () => share({ source: s, item }),
                      move: (folderId) => void update({ folderId }),
                      moveToNew: () => {
                        edit(s.id);
                        name({ kind: 'new', moving: item });
                      },
                    },
                  }}
                />
              </ArtifactFrameOrigin.Provider>
            );
          })}
        </ul>
        {result.more && (
          <div className="flex justify-center">
            <Action onClick={() => set((v) => ({ ...v, [key]: v[key] + 1 }))}>Load more</Action>
          </div>
        )}
      </section>
    );
  const failed = new Set([...recent.failed, ...pinned.failed]);
  return (
    <>
      <PageBody label="Artifacts" restoreKey="artifacts">
        <PageHeading
          title="Artifacts"
          description="Documents, slides and apps created across your gateways."
          actions={
            <Action
              tone="outline"
              size="field"
              onClick={() => {
                pick('');
                start(true);
              }}
            >
              <Plus size={15} />
              New artifact
            </Action>
          }
        />
        <PageToolbar>
          <SearchField
            className="min-w-44 flex-1"
            label="Search artifacts"
            value={typed}
            onValueChange={(typed) => change({ typed })}
          />
          <FilterSelect
            label="Type"
            options={TYPE_FILTERS}
            value={type}
            onValueChange={(type) => change({ type })}
          />
          {sources.length > 1 && (
            <FilterSelect
              label="Gateway"
              options={[
                { label: 'All gateways', value: '' },
                ...sources.map((s) => ({ label: s.name, value: s.id })),
              ]}
              value={chosen?.id ?? ''}
              onValueChange={(gateway) => change({ gateway, author: '', place: ALL })}
            />
          )}
          <FilterSelect
            label="Author"
            options={[
              { label: 'All authors', value: '' },
              ...agents
                .filter((a) => !chosen || a.source === chosen)
                .map(({ source, agent }) => ({
                  value: `${source.id}/${agent.id}`,
                  label: agent.name + (chosen ? '' : ` · ${source.name}`),
                })),
            ]}
            value={author && chosen ? `${chosen.id}/${author}` : ''}
            onValueChange={(key) => {
              const [gateway, author] = key.split('/');
              change({ gateway: gateway || chosen?.id || '', author: author ?? '', place: ALL });
            }}
          />
          <Action
            tone="outline"
            size="field"
            onClick={() => {
              if (chosen) {
                edit(chosen.id);
                name({ kind: 'new' });
              } else add(true);
            }}
            disabled={chosen && !chosen.available}
          >
            <FolderPlus size={14} />
            New folder
          </Action>
        </PageToolbar>
        {chosen && places.length > 1 && (
          <ArtifactFolders
            places={places}
            at={place}
            onGo={(place) => change({ place })}
            onRename={(folder) => {
              edit(chosen.id);
              name({ kind: 'folder', folder });
            }}
            onDelete={(folder) => {
              edit(chosen.id);
              doom({ folder });
            }}
          />
        )}
        {failed.size > 0 && (
          <div role="status" className="flex items-center gap-3 text-sm text-muted">
            {[...failed]
              .map((s) => `${s.name} · ${s.available ? 'Could not load' : s.status}`)
              .join(', ')}
            <Action onClick={() => void index.invalidateQueries()}>Retry</Action>
          </div>
        )}
        {group('Pinned', pinned, 'pinned')}
        {group('Recent', recent, 'recent')}
        {recent.loading || pinned.loading ? (
          <ArtifactsGridSkeleton count={3} />
        ) : (
          !failed.size &&
          !recent.rows.length &&
          !pinned.rows.length && (
            <p className={`${surfaceCard} p-4 text-sm text-muted`}>
              {q || type || author
                ? 'No matching artifacts.'
                : place.key === ALL
                  ? 'No artifacts here yet.'
                  : 'Nothing in this folder yet.'}
            </p>
          )
        )}
      </PageBody>
      {target?.available && dialogs}
      <Overlay open={adding} onOpenChange={add} size="form" title="Choose a gateway">
        <div className="grid gap-2 overlay-body">
          {sources
            .filter((s) => s.available)
            .map((s) => (
              <Action
                key={s.id}
                onClick={() => {
                  add(false);
                  edit(s.id);
                  name({ kind: 'new' });
                }}
              >
                {s.name}
              </Action>
            ))}
          <OverlayActions>
            <Action onClick={() => add(false)}>Cancel</Action>
          </OverlayActions>
        </div>
      </Overlay>
      <Overlay
        open={create || !!sharing}
        size="form"
        onOpenChange={() => {
          start(false);
          share(undefined);
        }}
        title={sharing ? 'Open with agent' : prompt ? 'Choose an agent' : 'New artifact'}
      >
        <div className="grid gap-4 overlay-body">
          {create && !prompt ? (
            <ArtifactStarters onStart={pick} />
          ) : (
            <>
              {sharing && (
                <p className="text-sm text-muted">
                  This new chat can read and edit the original artifact. Changes are saved in its
                  version history.
                </p>
              )}
              {sources
                .filter(
                  (s) =>
                    s.available &&
                    (sharing
                      ? s === sharing.source || s.id === sharing.source.id
                      : !placeProject(place) || s === chosen),
                )
                .map((s) => (
                  <section key={s.id} className="grid gap-2">
                    <SectionHeading title={s.name} />
                    {agents
                      .filter((a) => a.source === s)
                      .sort(
                        (a, b) =>
                          Number(b.agent.id === preferred) - Number(a.agent.id === preferred),
                      )
                      .map(({ agent }) => (
                        <Action
                          key={agent.id}
                          disabled={busy}
                          onClick={() => void begin(s, agent.id)}
                        >
                          {agent.name}
                        </Action>
                      ))}
                  </section>
                ))}
              {!agents.length && <p className="text-sm text-muted">No agents available.</p>}
            </>
          )}
          <OverlayActions>
            <Action
              tone="quiet"
              onClick={() => {
                start(false);
                share(undefined);
              }}
            >
              Cancel
            </Action>
          </OverlayActions>
        </div>
      </Overlay>
    </>
  );
}

export function Detail({ source, id }: { source: Source; id: string }) {
  const router = useRouter();
  const back = () => router.push(root);
  const query = useQuery({
    queryKey: ['library', source.id, id],
    queryFn: () => source.library.detail(id),
    staleTime: 0,
    gcTime: 0,
  });
  const item = query.data;
  if (!item)
    return (
      <PageBody label="Artifact">
        <PageHeading
          onBack={back}
          title={query.isError ? 'Artifact unavailable' : 'Opening artifact…'}
        />
      </PageBody>
    );
  const author = item.authorId;
  return (
    <section
      aria-label={item.title}
      className="flex h-full min-h-0 flex-col [--inspector-inset:1rem]"
    >
      <ArtifactView
        page
        api={source.library}
        profileId={`library:${source.id}`}
        artifact={item}
        onBack={back}
        onFix={
          author && !item.sessionDeleted
            ? (text) =>
                void attempt(async () => {
                  await source.api.send(author, item.sessionId, text, [], crypto.randomUUID());
                  router.push(agentPath(author, `sessions/${item.sessionId}`));
                })
            : undefined
        }
      />
    </section>
  );
}
