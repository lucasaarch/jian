'use client';

import { AGENT_SESSION_CHANNEL, GATEWAY_SESSION_CHANNEL } from '@jian/contracts';
import { onlineManager, useQuery } from '@tanstack/react-query';
import { Folder } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ToolbarGroups } from '../../kit/toolbar-groups';
import type { MediaUpload, Message, Run, Session } from '../../lib/api';
import { GatewayAnswer } from '../../lib/api/result';
import { conversationName, workspaceName } from '../../lib/conversation-name';
import { agentPath } from '../../lib/navigation';
import { usePhone } from '../../lib/phone';
import {
  useActivities,
  useAgent,
  useAgents,
  useChannels,
  useContacts,
  useProjects,
  useProviderModels,
  useSessions,
} from '../../lib/query/agent';
import { keys } from '../../lib/query/keys';
import { draftKey } from '../../lib/stores/drafts';
import { COMPACT_COMMAND, sendNow } from '../../lib/stores/outbox';
import { useUsage } from '../../lib/usage';
import { useRefresh } from '../../lib/workspace';
import { useParams, useRouter, useSearchParams } from '../../platform/navigation';
import type { SectionActions } from '../props';
import { AgentToolbar } from './agent-toolbar';
import { ArtifactsDrawer } from './artifacts/artifacts-drawer';
import { ChangesDrawer } from './changes-drawer';
import { Composer } from './composer';
import { ContextRing } from './context-ring';
import { ModelNames, prettyModel } from './crew';
import { CrewDrawer } from './crew-drawer';
import { ConversationDock } from './dock';
import { DraftPane } from './draft-pane';
import { FileView } from './files/file-view';
import { FilesDrawer } from './files/files-drawer';
import { useFiles } from './files/store';
import { GitHubDrawer, GitHubLinks } from './github';
import { History } from './history';
import { InspectorLayout } from './inspector-host';
import { InspectorPageTools } from './inspector-opener';
import { SessionModel } from './model-picker';
import { SessionObjective } from './objective';
import { SessionProtection } from './protection-menu';
import { SessionAgents } from './session-agents';
import { SessionChangesButton } from './session-changes-button';
import { SessionForwards } from './session-forwards';
import { SessionProcesses } from './session-processes';
import { SessionPulls } from './session-pulls';
import { SessionWorktrees, useChangesFlag } from './session-worktrees';
import { TerminalDrawer } from './terminal/drawer';
import { ProcessDrawer } from './terminal/process-drawer';

const isGateway = (session: Session) => session.channel === GATEWAY_SESSION_CHANNEL;
/**
 * While a chat is on screen the panel says it was read, now and then: what arrives in it is
 * read as it arrives, and the gateway sends no notification about a chat being looked at.
 */
const READING_MS = 30_000;
/**
 * The chat a channel's conversation is answered in, as people call it. Email has none: its
 * decisions are answered here, in the panel.
 */
const chatName = (session: Session) =>
  session.channel === 'email'
    ? undefined
    : session.channel === 'telegram'
      ? 'Telegram'
      : 'WhatsApp';
const isMessaging = (session: Session) =>
  ['whatsapp', 'telegram', 'email'].includes(session.channel);
const isAgent = (session: Session) => session.channel === AGENT_SESSION_CHANNEL;
/** A conversation with a bar under it: a chat's composer, or a channel's settings. */
const docked = (session: Session) => isGateway(session) || isMessaging(session) || isAgent(session);

/**
 * The open conversation of an agent, whose list the sidebar draws. The conversation is the
 * address's; with none, a new chat is written in its place until the first message makes it
 * real. `?new` asks for a fresh one.
 */
export function Sessions({ api, mutate, busy }: SectionActions) {
  const profile = useAgent();
  const sessions = useSessions();
  const contacts = useContacts();
  const channels = useChannels();
  const projects = useProjects();
  const phone = usePhone();
  const activities = useActivities();
  const profiles = useAgents();
  const router = useRouter();
  const refresh = useRefresh();
  const { sessionId } = useParams<{ sessionId?: string }>();
  const selected = sessionId ? decodeURIComponent(sessionId) : undefined;
  const search = useSearchParams();
  // The request stays in the address while the chat is written: going back leaves it, and a
  // phone knows the draft is what is on screen. Its first message replaces it with the chat.
  const asked = search.has('new');
  const draft = !selected;
  // A conversation opened, each one; the new chat's screen, each time it is come to.
  useUsage(selected ? 'chat' : 'new_chat', selected);
  const listed = selected ? sessions.find((session) => session.id === selected) : undefined;
  // A direct link can name a conversation the gateway deliberately omits from the thread list.
  const detail = useQuery({
    queryKey: ['profile', profile.id, 'session-detail', selected],
    queryFn: () => api.session(profile.id, selected ?? ''),
    enabled: Boolean(selected && !listed),
  });
  const active: Session | undefined = listed ?? detail.data;
  const [replyTo, setReplyTo] = useState<Message>();
  useEffect(
    () =>
      setReplyTo((current) =>
        current && (current.sessionId !== selected || current.profileId !== profile.id)
          ? undefined
          : current,
      ),
    [selected, profile.id],
  );
  const providerModels = useProviderModels();
  // Agents' models by the name their provider gives, the id read as a name when it gives none.
  const modelName = ({ providerId, modelId }: { providerId: string; modelId: string }) =>
    providerModels[providerId]?.models.find((model) => model.id === modelId)?.displayName ??
    prettyModel(modelId);
  // Bumped by a sent message, so the open history reads again instead of waiting for its poll.
  const [sent, setSent] = useState(0);
  // The turn at work in the open conversation, as its history last read it.
  const [working, setWorking] = useState<Run>();
  // The same read as the badge's, so one answer serves both. The Inspector offers Changes for a
  // worktree the gateway holds, which is a checkout with no project.
  const { data: worktrees } = useQuery({
    queryKey: keys.sessionWorktrees(profile.id, active?.id ?? ''),
    queryFn: () => api.sessionWorktrees(profile.id, active?.id ?? ''),
    enabled: Boolean(active),
  });
  // A worktree where the conversation works now: one on a machine it no longer targets is not.
  const place = active?.remoteMachineId ?? 'gateway';
  const hasWorktree = Boolean(worktrees?.some((item) => item.place === place));
  const activeWorktree = worktrees?.find((item) => item.place === place);
  useChangesFlag(active?.id, hasWorktree);
  // A project file read in the chat's place: the chat stays beneath it, out of reach meanwhile.
  const reading = useFiles((state) => Boolean(active && state.open[active.id]));
  const answered = () => {
    setSent((value) => value + 1);
    void refresh();
  };

  const onScreen = active && isGateway(active) ? active.id : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new last message is read as it arrives.
  useEffect(() => {
    if (!onScreen) return;
    // Read means in front of the owner: a window left open behind another app is not being
    // read, and what arrives there is theirs to be notified about.
    const mark = () => {
      if (
        onlineManager.isOnline() &&
        document.visibilityState === 'visible' &&
        document.hasFocus()
      ) {
        void api.markSessionRead(profile.id, onScreen).catch(() => {});
      }
    };
    mark();
    const timer = setInterval(mark, READING_MS);
    const resume = onlineManager.subscribe((online) => {
      if (online) mark();
    });
    document.addEventListener('visibilitychange', mark);
    window.addEventListener('focus', mark);
    return () => {
      clearInterval(timer);
      resume();
      document.removeEventListener('visibilitychange', mark);
      window.removeEventListener('focus', mark);
    };
  }, [onScreen, active?.lastMessage?.at]);

  if (draft) {
    const project = search.get('project');
    return (
      <div className="messenger">
        <DraftPane
          // A new request starts the draft over; the idle draft keeps its words meanwhile.
          key={asked ? search.toString() : 'idle'}
          api={api}
          profile={profile}
          project={projects.find((item) => item.id === project) ?? null}
          // The draft became this conversation; going back should not return to the draft.
          opened={(id) =>
            router.replace(agentPath(profile.id, `sessions/${encodeURIComponent(id)}`))
          }
          sent={answered}
          refresh={() => void refresh()}
        />
        {/* A new chat has an Inspector too where the host wraps the whole panel. */}
        <TerminalDrawer api={api} profileId={profile.id} />
      </div>
    );
  }

  if (!active && detail.isPending) {
    return (
      <div className="messenger">
        <div className="conversation-pane grid place-items-center text-sm text-muted" role="status">
          Loading conversation…
        </div>
      </div>
    );
  }

  if (
    !active &&
    detail.error &&
    !(detail.error instanceof GatewayAnswer && detail.error.status === 404)
  ) {
    throw detail.error;
  }

  if (!active) {
    return (
      <div className="messenger">
        <section className="conversation-pane grid place-items-center px-6 text-center">
          <div className="grid max-w-sm gap-2">
            <h2 className="text-base font-semibold text-ink">This conversation is not here</h2>
            <p className="text-sm">It was deleted, or the link points to another agent.</p>
          </div>
        </section>
      </div>
    );
  }

  const contact = contacts.find(
    (item) => item.sessionId === active.id && item.profileId === profile.id,
  );
  // The subagents at work, the pull requests the agent created and where the objective stands,
  // beside where it runs.
  const badges = (className = '') => (
    <span className={`session-badges ${className}`}>
      <SessionAgents sessionId={active.id} />
      {/* Discard waits for the turn to end; the rest steer into it, as the composer does. */}
      <SessionWorktrees
        api={api}
        profileId={profile.id}
        sessionId={active.id}
        busy={working?.sessionId === active.id}
        onAction={answered}
      />
      <SessionProcesses api={api} profileId={profile.id} sessionId={active.id} />
      <SessionPulls api={api} profileId={profile.id} sessionId={active.id} />
      <SessionForwards api={api} profileId={profile.id} sessionId={active.id} />
      {active.objective && <SessionObjective objective={active.objective} />}
    </span>
  );
  const upload = (file: MediaUpload) => api.upload(profile.id, active.id, file);
  const waits = activities.find((run) => run.sessionId === active.id && run.status === 'waiting');
  const project = workspaceName(active, projects);

  return (
    <div className="messenger">
      <section
        className="conversation-pane"
        aria-label={conversationName(active, { projects, contacts, profiles })}
      >
        {!phone && (
          <ToolbarGroups
            ariaLabel="Page toolbar"
            leading={
              <>
                {project && (
                  <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
                    <Folder size={15} className="shrink-0" aria-hidden="true" />
                    <span className="truncate" title={project}>
                      <span className="sr-only">Project: </span>
                      {project}
                    </span>
                  </span>
                )}
                <SessionChangesButton
                  api={api}
                  profileId={profile.id}
                  sessionId={active.id}
                  eligible={Boolean(
                    worktrees && (active.projectId || active.folders?.length || hasWorktree),
                  )}
                  worktree={activeWorktree?.name}
                  folder={active.folders?.[0]}
                />
                {badges(project ? 'ml-2' : '')}
              </>
            }
            trailing={<InspectorPageTools />}
            className="page-content-toolbar"
          />
        )}
        <ModelNames.Provider value={modelName}>
          <GitHubLinks api={api}>
            {/* The Inspector beside the conversation runs from the top of the pane. */}
            <InspectorLayout>
              <div className="conversation-main">
                <div className="conversation-column">
                  {/* A conversation without a bar at the bottom keeps its badges in the corner. */}
                  {phone && !docked(active) && <div className="pane-badges">{badges()}</div>}
                  <div className="conversation-chat" inert={reading}>
                    <History
                      key={active.id}
                      agent={profile}
                      agents={profiles}
                      api={api}
                      profileId={profile.id}
                      projectId={active.projectId ?? undefined}
                      machineId={active.remoteMachineId ?? undefined}
                      severalProjects={Boolean(active.projectIds?.length)}
                      folders={active.folders}
                      sessionId={active.id}
                      revision={sent}
                      group={active.scope === 'group' || contact?.scope === 'group'}
                      chat={isMessaging(active) ? chatName(active) : undefined}
                      empty={
                        isGateway(active)
                          ? `Write to ${profile.name} below.`
                          : 'Messages arriving through the channel show up here.'
                      }
                      initialRun={activities
                        .filter((run) => run.sessionId === active.id)
                        .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
                        .at(-1)}
                      // A failed turn is retried where the panel answers the conversation itself.
                      retryRun={
                        isGateway(active) ? (run) => api.retryRun(profile.id, run.id) : undefined
                      }
                      onAnswered={answered}
                      onReply={isGateway(active) ? setReplyTo : undefined}
                      onWork={setWorking}
                    />
                    {docked(active) && (
                      <ConversationDock key={`dock-${active.id}`}>
                        {isGateway(active) ? (
                          <Composer
                            key={`composer-${active.id}`}
                            draftKey={draftKey(profile.id, active.id)}
                            focusOnMount
                            name={profile.name}
                            replyTo={replyTo}
                            onCancelReply={() => setReplyTo(undefined)}
                            modelControl={
                              <>
                                <ContextRing
                                  key={`composer-context-${active.id}`}
                                  profileId={profile.id}
                                  sessionId={active.id}
                                  // Through the outbox like a message, so the agent shows as
                                  // starting at once: sent straight, nothing moved until the
                                  // next read, and a click that seemed lost was made again.
                                  compact={async () =>
                                    sendNow({
                                      sessionId: active.id,
                                      text: COMPACT_COMMAND,
                                      mediaIds: [],
                                      deliver: (key) =>
                                        api.send(profile.id, active.id, COMPACT_COMMAND, [], key),
                                      delivered: answered,
                                    })
                                  }
                                />
                                <SessionProtection
                                  remembers
                                  key={`composer-protection-${active.id}`}
                                  api={api}
                                  profileId={profile.id}
                                  session={active}
                                  saved={() => void refresh()}
                                />
                                <SessionModel
                                  key={`composer-model-${active.id}`}
                                  api={api}
                                  profileId={profile.id}
                                  session={active}
                                  className="composer-model-control"
                                  remembers
                                  saved={() => void refresh()}
                                />
                              </>
                            }
                            status={phone ? badges() : undefined}
                            // Writing instead of deciding declines, and the words reach the agent.
                            placeholder={
                              waits?.approval
                                ? 'Write to decline and say why…'
                                : waits
                                  ? 'Answer to continue…'
                                  : undefined
                            }
                            upload={upload}
                            // Shown in the conversation at once and sent behind it, as a messenger
                            // does, the files still uploading included: one that fails stays
                            // there to be sent again.
                            send={async (text, files, replyToId) =>
                              sendNow({
                                sessionId: active.id,
                                text,
                                mediaIds: [],
                                attached: { files, upload },
                                ...(replyTo
                                  ? { replyTo: { id: replyTo.id, content: replyTo.content } }
                                  : {}),
                                deliver: (key, mediaIds) =>
                                  api.send(profile.id, active.id, text, mediaIds, key, replyToId),
                                delivered: answered,
                              })
                            }
                            onSent={answered}
                            stop={
                              working?.sessionId === active.id
                                ? async () => {
                                    await api.cancelRun(profile.id, working.id);
                                    answered();
                                  }
                                : undefined
                            }
                          />
                        ) : (
                          <AgentToolbar
                            key={`toolbar-${active.id}`}
                            api={api}
                            mutate={mutate}
                            busy={busy}
                            profileId={profile.id}
                            session={active}
                            messaging={isMessaging(active)}
                            contact={contact}
                            channels={channels}
                            badges={badges()}
                            saved={() => void refresh()}
                          />
                        )}
                      </ConversationDock>
                    )}
                  </div>
                  <FileView api={api} profileId={profile.id} sessionId={active.id} />
                </div>
                <CrewDrawer api={api} profileId={profile.id} profile={profile} />
                <ChangesDrawer api={api} profileId={profile.id} />
                <FilesDrawer api={api} profileId={profile.id} />
                <ArtifactsDrawer
                  api={api}
                  profileId={profile.id}
                  // Fix on an Artifact that failed is the owner's message, sent as the
                  // composer sends one: into the turn running, if there is one.
                  ask={
                    isGateway(active)
                      ? (text) =>
                          sendNow({
                            sessionId: active.id,
                            text,
                            mediaIds: [],
                            deliver: (key) => api.send(profile.id, active.id, text, [], key),
                            delivered: answered,
                          })
                      : undefined
                  }
                />
                <TerminalDrawer api={api} profileId={profile.id} sessionId={active.id} />
                <ProcessDrawer api={api} profileId={profile.id} />
                {/* Any conversation can have its agent settle a pull request's conflicts, and the
                  owner merges from it whichever channel it came on. */}
                <GitHubDrawer
                  api={api}
                  profileId={profile.id}
                  fixConflicts={async (pull) => {
                    await api.fixGithubConflicts(profile.id, active.id, pull);
                    answered();
                  }}
                />
              </div>
            </InspectorLayout>
          </GitHubLinks>
        </ModelNames.Provider>
      </section>
    </div>
  );
}
