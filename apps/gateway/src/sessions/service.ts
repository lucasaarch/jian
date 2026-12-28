import { randomUUID } from 'node:crypto';
import {
  AGENT_SESSION_CHANNEL,
  GATEWAY_SESSION_CHANNEL,
  gatewaySessionInputSchema,
  gatewaySessionTargetSchema,
  LEARNING_SESSION_CHANNEL,
  MESSAGES_PAGE,
  type Message,
  messageReactionInputSchema,
  type Profile,
  REMOTE_FILES_CAPABILITY,
  type RemoteFilesAnswer,
  type RemoteFilesOp,
  type Session,
  type SessionFiles,
  type SessionObjective,
  sessionChangesQuerySchema,
  sessionFileQuerySchema,
  sessionModelSchema,
  sessionObjectiveInputSchema,
  sessionPinSchema,
  sessionProtectionSchema,
  sessionRenameSchema,
  sessionSchema,
  TASK_SESSION_CHANNEL,
} from '@jian/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { projectCheckout } from '../agent/workspace-home.js';
import { keepArtifactsOf } from '../artifacts/folders.js';
import { type Clock, nowIso } from '../core/clock.js';
import { assertFound, GatewayError } from '../core/errors.js';
import { recordEvent } from '../core/events.js';
import { watchersOfSession } from '../pulls/repository.js';
import { sessionContext } from '../runs/context-usage.js';
import { sessionTimeline, sessionToolStep } from '../runs/timeline.js';
import type { Queryable, Store } from '../storage/database.js';
import {
  artifactAccess,
  messages,
  projects,
  remoteMachines,
  runs,
  sessionArtifacts,
} from '../storage/schema.js';
import { settledRuns } from '../worktrees/repository.js';
import { checkoutChanges, readChanges, worktreeMergeBase } from './changes.js';
import { listCreatedPullAnswers } from './created-pulls.js';
import { listRootFiles, readRootFile, sessionFileRoots } from './files.js';
import { compactLoads } from './loads.js';
import { isLocalMachineId, sessionMachineId } from './local-machine.js';
import { cloneOnMachine, MachineAnswers, machineReader } from './machine-checkout.js';
import { objectiveAt, sanitizeObjectiveText } from './objective.js';
import type { SessionStart } from './port.js';
import { pullLinksIn } from './pull-links.js';
import {
  deleteSession as deleteSessionRecord,
  findMessage,
  findOwnSession,
  findPeerSession,
  findSession,
  insertMessage,
  insertSession,
  lastMessageAt,
  lastMessageLine,
  lastMessages,
  listSessionMessages,
  listSessions,
  listUncompactedMessages,
  markSessionRead,
  messageCursor,
  renameSession,
  setGatewaySessionTarget,
  setSessionModel,
  setSessionObjective,
  setSessionPin,
  setSessionProtection,
  workspaceOfSession,
  writeSessionSummary,
} from './repository.js';

/** The lookup a session needs from profiles, reading through whatever transaction it is given. */
type ProfileLookup = {
  profile(id: string, reader?: Queryable): Promise<Profile>;
};

export class Sessions {
  private reactionDelivery?: (
    tx: Queryable,
    session: Session,
    message: Message,
    emoji: string | null,
    runId?: string,
  ) => Promise<void>;
  useReactionDelivery(deliver: NonNullable<Sessions['reactionDelivery']>): void {
    this.reactionDelivery = deliver;
  }

  async react(
    profileId: string,
    sessionId: string,
    messageId: string,
    input: unknown,
    actor: 'owner' | 'agent' = 'owner',
    runId?: string,
  ): Promise<Message> {
    const { emoji } = messageReactionInputSchema.parse(input);
    return this.store.transaction(profileId, async (tx) => {
      const session = await this.session(profileId, sessionId, tx);
      const message = assertFound(
        await findMessage(tx, profileId, sessionId, messageId),
        'Message',
      );
      if (
        (actor === 'agent' && message.role !== 'user') ||
        (actor === 'owner' && message.role !== 'assistant')
      )
        throw new GatewayError(400, 'React to the other participant’s message');
      const current = message.reactions ?? [];
      if ((current.find((item) => item.actor === actor)?.emoji ?? null) === emoji) return message;
      if (
        actor === 'agent' &&
        ![GATEWAY_SESSION_CHANNEL, AGENT_SESSION_CHANNEL, TASK_SESSION_CHANNEL].includes(
          session.channel,
        )
      ) {
        if (!this.reactionDelivery)
          throw new GatewayError(409, 'Channel reactions are unavailable');
        await this.reactionDelivery(tx, session, message, emoji, runId);
      }
      const reactions = current.filter((item) => item.actor !== actor);
      if (emoji) reactions.push({ actor, emoji });
      await tx
        .update(messages)
        .set({ reactions })
        .where(and(eq(messages.profileId, profileId), eq(messages.id, message.id)));
      await recordEvent(tx, this.clock, profileId, 'session.reaction', { sessionId, messageId });
      return { ...message, reactions };
    });
  }
  constructor(
    private readonly store: Store,
    private readonly profiles: ProfileLookup,
    private readonly clock: Clock = Date.now,
    /** This gateway runs on the owner's own computer: a desktop app's. */
    private readonly ownComputer = false,
  ) {}

  private worktreeRecords: (
    profileId: string,
    sessionId: string,
  ) => Promise<{ name: string; path: string; base: string; place: string }[]> = async () => [];

  /**
   * Worktrees are built after sessions (they need the machines and keys sessions does not), so
   * the changes route reads them through this once they exist.
   */
  useWorktrees(records: typeof this.worktreeRecords) {
    this.worktreeRecords = records;
  }

  private machineFiles?: (
    profileId: string,
    machineId: string,
    op: RemoteFilesOp,
  ) => Promise<RemoteFilesAnswer>;
  private readonly machineAnswers = new MachineAnswers(() => this.clock());

  /** How the changes route reads a checkout on a machine: the machine's file operations. */
  useMachineFiles(files: NonNullable<typeof this.machineFiles>) {
    this.machineFiles = files;
  }

  /** Creates an owner chat without changing the singleton used by older clients. */
  async createGatewaySession(profileId: string, input: unknown) {
    const data = gatewaySessionInputSchema.parse(input);

    return this.store.transaction(profileId, async (tx) => {
      await this.profiles.profile(profileId, tx);
      const workspace = await this.workspace(profileId, data, tx);

      const session: Session = {
        id: randomUUID(),
        profileId,
        title: null,
        channel: GATEWAY_SESSION_CHANNEL,
        ...(workspace.projectId ? { projectId: workspace.projectId } : {}),
        ...(workspace.remoteMachineId ? { remoteMachineId: workspace.remoteMachineId } : {}),
        ...workspace.rest,
        protection: 'ask',
        createdAt: nowIso(this.clock),
      };
      await insertSession(tx, session);
      if (data.artifactId) {
        const [item] = await tx
          .select({ id: sessionArtifacts.id })
          .from(sessionArtifacts)
          .where(eq(sessionArtifacts.id, data.artifactId))
          .for('key share');
        await tx
          .insert(artifactAccess)
          .values({ sessionId: session.id, artifactId: assertFound(item, 'Artifact').id });
      }
      await recordEvent(tx, this.clock, profileId, 'session.created', session);
      return session;
    });
  }

  /**
   * The chat a schedule opens for one of its runs, named after it. Its id comes from the run's
   * key, so a second worker reaching the same time finds this chat instead of opening another.
   * It starts on Auto: nobody is there to approve at the hour it runs, and a run left waiting
   * until morning would do its work a day late.
   */
  async scheduledChat(profileId: string, id: string, title: string, model?: Session['model']) {
    return this.store.transaction(profileId, async (tx) => {
      const found = await findSession(tx, profileId, id);
      if (found) return found;

      const session: Session = {
        id,
        profileId,
        title,
        channel: GATEWAY_SESSION_CHANNEL,
        protection: 'auto',
        ...(model ? { model } : {}),
        createdAt: nowIso(this.clock),
      };
      await insertSession(tx, session);
      await recordEvent(tx, this.clock, profileId, 'session.created', session);
      return session;
    });
  }

  /**
   * The owner has read this conversation up to now: the panel stops marking it unread. The
   * panel says so again now and then while the chat is on screen, which is also how the
   * gateway knows not to notify about a chat the owner is looking at. Only a read that made
   * something read is an event: the rest would only wake every other panel to read the list.
   */
  async markRead(profileId: string, sessionId: string) {
    return this.store.transaction(profileId, async (tx) => {
      const before = await this.session(profileId, sessionId, tx);
      await markSessionRead(tx, profileId, sessionId, new Date(this.clock()));
      const latest = await lastMessageAt(tx, profileId, sessionId);
      if (latest && (!before.readAt || Date.parse(before.readAt) < latest.getTime())) {
        await recordEvent(tx, this.clock, profileId, 'session.read', { sessionId });
      }
      return this.session(profileId, sessionId, tx);
    });
  }

  async setGatewayTarget(profileId: string, sessionId: string, input: unknown) {
    const data = gatewaySessionTargetSchema.parse(input);
    return this.store.transaction(profileId, async (tx) => {
      const current = await this.session(profileId, sessionId, tx);
      if (current.channel !== GATEWAY_SESSION_CHANNEL) {
        throw new GatewayError(409, 'Only Gateway chats can change project or machine');
      }
      const [active] = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.profileId, profileId),
            eq(runs.sessionId, sessionId),
            inArray(runs.status, ['queued', 'running']),
          ),
        )
        .limit(1);
      if (active) {
        throw new GatewayError(
          409,
          'Wait for this conversation to finish before changing its target',
        );
      }
      const workspace = await this.workspace(profileId, data, tx);
      return assertFound(
        await setGatewaySessionTarget(
          tx,
          profileId,
          sessionId,
          workspace.projectId,
          workspace.remoteMachineId ?? null,
          workspaceOfSession(workspace.rest),
        ),
        'Session',
      );
    });
  }

  /**
   * What a chat will work on, checked. Folders are the one way out of the directory agents share
   * on a server, so it only takes them for a machine: on its own disk they would reach the
   * gateway's files. A desktop app's own gateway is on the owner's computer already.
   */
  private async workspace(
    profileId: string,
    data: {
      projectId?: string | null | undefined;
      projectIds?: string[] | undefined;
      folders?: string[] | undefined;
      cloneInto?: string | undefined;
      remoteMachineId?: string | null | undefined;
    },
    tx: Queryable,
  ) {
    const localTarget = isLocalMachineId(data.remoteMachineId);
    const remoteMachineId = sessionMachineId(data.remoteMachineId);
    const ids = [
      ...new Set([...(data.projectId ? [data.projectId] : []), ...(data.projectIds ?? [])]),
    ];
    const folders = [...new Set(data.folders ?? [])];
    if (folders.length && ids.length) {
      throw new GatewayError(400, 'A chat works on folders or on repositories, not on both.');
    }
    if (folders.length && !remoteMachineId && !this.ownComputer) {
      throw new GatewayError(400, 'Folders belong to a machine: this gateway has none of its own.');
    }
    if (data.cloneInto && (!(remoteMachineId || localTarget) || !ids.length)) {
      throw new GatewayError(400, 'A clone destination needs repositories and a machine.');
    }
    for (const id of ids) {
      const [project] = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, id), eq(projects.profileId, profileId)))
        .limit(1);
      assertFound(project, 'Project');
    }
    if (remoteMachineId) await this.assertMachine(remoteMachineId, tx);

    return {
      // One repository keeps binding the chat to it, as it always has.
      projectId: ids.length === 1 ? (ids[0] ?? null) : null,
      ...(remoteMachineId ? { remoteMachineId } : {}),
      rest: {
        ...(ids.length > 1 ? { projectIds: ids } : {}),
        ...(folders.length ? { folders } : {}),
        ...(data.cloneInto ? { cloneInto: data.cloneInto } : {}),
      },
    };
  }

  /** Every agent may use every machine; a chat can only aim at one that exists. */
  private async assertMachine(machineId: string, tx: Queryable) {
    const [machine] = await tx
      .select({ id: remoteMachines.id })
      .from(remoteMachines)
      .where(eq(remoteMachines.id, machineId))
      .limit(1);
    if (!machine) throw new GatewayError(404, 'Remote machine not found');
  }

  /** A caller already inside a profile transaction passes it in: this store never nests locks. */
  /**
   * `scope` and `start` are the gateway's to set, for a channel conversation; the public input
   * has neither.
   */
  async createSession(
    profileId: string,
    input: unknown,
    transaction?: Queryable,
    scope?: 'direct' | 'group',
    start?: SessionStart,
  ) {
    const data = sessionSchema.parse(input);

    const write = async (tx: Queryable) => {
      await this.profiles.profile(profileId, tx);

      const session: Session = {
        ...data,
        title: data.title ?? null,
        id: randomUUID(),
        profileId,
        ...(scope ? { scope } : {}),
        protection: start?.protection ?? 'ask',
        createdAt: nowIso(this.clock),
      };

      await insertSession(tx, session);
      await recordEvent(tx, this.clock, profileId, 'session.created', session);

      return session;
    };

    return transaction ? write(transaction) : this.store.transaction(profileId, write);
  }

  /** A private transcript for one ephemeral worker, never a chat the owner can message. */
  async taskSession(profileId: string, title: string, tx: Queryable): Promise<Session> {
    await this.profiles.profile(profileId, tx);
    const session: Session = {
      id: randomUUID(),
      profileId,
      title: title.slice(0, 160),
      channel: TASK_SESSION_CHANNEL,
      protection: 'auto',
      createdAt: nowIso(this.clock),
    };
    await insertSession(tx, session);
    return session;
  }

  /**
   * Names a conversation. The owner may do this at any time; the agent does it once, from the
   * first message, and only while the name is still empty — a rename is never overwritten.
   */
  async renameSession(profileId: string, sessionId: string, input: unknown) {
    const { title } = sessionRenameSchema.parse(input);

    return this.store.transaction(profileId, async (tx) => {
      if ((await this.session(profileId, sessionId, tx)).channel === TASK_SESSION_CHANNEL) {
        throw new GatewayError(403, 'Subagent sessions are read-only');
      }
      const session = assertFound(await renameSession(tx, profileId, sessionId, title), 'Session');

      await recordEvent(tx, this.clock, profileId, 'session.renamed', session);

      return session;
    });
  }

  async setPin(profileId: string, sessionId: string, input: unknown) {
    const { pinned } = sessionPinSchema.parse(input);
    return this.store.transaction(profileId, async (tx) => {
      if ((await this.session(profileId, sessionId, tx)).channel === TASK_SESSION_CHANNEL) {
        throw new GatewayError(403, 'Subagent sessions are read-only');
      }
      const session = assertFound(await setSessionPin(tx, profileId, sessionId, pinned), 'Session');
      await recordEvent(tx, this.clock, profileId, 'session.pinned', session);
      return session;
    });
  }

  /**
   * Removes a chat and its transcript while leaving a channel contact ready to reopen it. Its
   * Artifacts stay on the owner's page, under the project it was in.
   */
  async deleteSession(profileId: string, sessionId: string) {
    return this.store.transaction(profileId, async (tx) => {
      const session = await this.session(profileId, sessionId, tx);
      if (session.channel === LEARNING_SESSION_CHANNEL) {
        throw new GatewayError(409, 'This built-in conversation cannot be deleted');
      }

      const [active] = await tx
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            eq(runs.profileId, profileId),
            eq(runs.sessionId, sessionId),
            inArray(runs.status, ['queued', 'running']),
          ),
        )
        .limit(1);
      if (active)
        throw new GatewayError(409, 'Wait for this conversation to finish before deleting it');

      await keepArtifactsOf(tx, profileId, sessionId);
      const deleted = assertFound(await deleteSessionRecord(tx, profileId, sessionId), 'Session');
      await recordEvent(tx, this.clock, profileId, 'session.deleted', {
        sessionId,
        channel: deleted.channel,
      });
      return deleted;
    });
  }

  /**
   * The model this conversation runs on from its next turn. A turn already under way keeps the
   * model it started with.
   */
  async setModel(profileId: string, sessionId: string, input: unknown) {
    const { model } = sessionModelSchema.parse(input);

    return this.store.transaction(profileId, async (tx) => {
      if ((await this.session(profileId, sessionId, tx)).channel === TASK_SESSION_CHANNEL) {
        throw new GatewayError(403, 'Subagent sessions are read-only');
      }
      const session = assertFound(
        await setSessionModel(tx, profileId, sessionId, model),
        'Session',
      );

      await recordEvent(tx, this.clock, profileId, 'session.model', {
        sessionId,
        model: model ? { providerId: model.providerId, modelId: model.modelId } : null,
      });

      return session;
    });
  }

  /**
   * Whether the agent asks before it acts in this conversation, from its next tool call. An
   * action already parked on an approval stays parked: switching to full access approves
   * nothing by itself.
   */
  async setProtection(profileId: string, sessionId: string, input: unknown) {
    const { protection } = sessionProtectionSchema.parse(input);

    return this.store.transaction(profileId, async (tx) => {
      if ((await this.session(profileId, sessionId, tx)).channel === TASK_SESSION_CHANNEL) {
        throw new GatewayError(403, 'Subagent sessions are read-only');
      }
      const session = assertFound(
        await setSessionProtection(tx, profileId, sessionId, protection),
        'Session',
      );

      await recordEvent(tx, this.clock, profileId, 'session.protection', { sessionId, protection });

      return session;
    });
  }

  /**
   * Sets or closes the durable objective for this conversation. Used by the panel, owner
   * commands, and the agent's objective tools.
   */
  async setObjective(
    profileId: string,
    sessionId: string,
    input: unknown,
    transaction?: Queryable,
  ) {
    // Truncate/sanitize before schema parse so a long paste becomes a short goal, not a 400.
    const prepared =
      input &&
      typeof input === 'object' &&
      'text' in input &&
      typeof (input as { text?: unknown }).text === 'string'
        ? {
            ...(input as Record<string, unknown>),
            text: sanitizeObjectiveText((input as { text: string }).text),
          }
        : input;
    const data = sessionObjectiveInputSchema.parse(prepared);
    const write = async (tx: Queryable) => {
      const current = await this.session(profileId, sessionId, tx);
      if (current.channel === TASK_SESSION_CHANNEL) {
        throw new GatewayError(403, 'Subagent sessions are read-only');
      }
      const at = nowIso(this.clock);
      const status = data.status ?? 'open';
      const text = data.text ?? current.objective?.text;
      if (!text) throw new GatewayError(400, 'An objective needs text');
      const objective = objectiveAt(text, status, at, {
        continuations: status === 'open' && data.text ? 0 : (current.objective?.continuations ?? 0),
        ...(data.note ? { note: data.note } : {}),
      });
      const session = assertFound(
        await setSessionObjective(tx, profileId, sessionId, objective),
        'Session',
      );
      await recordEvent(tx, this.clock, profileId, 'session.objective', {
        sessionId,
        status: objective.status,
        text: objective.text.slice(0, 200),
      });
      return session;
    };
    return transaction ? write(transaction) : this.store.transaction(profileId, write);
  }

  /** Agent/tool helper: write a fully formed objective row. */
  async writeObjective(
    profileId: string,
    sessionId: string,
    objective: SessionObjective,
    transaction?: Queryable,
  ) {
    const write = async (tx: Queryable) => {
      if ((await this.session(profileId, sessionId, tx)).channel === TASK_SESSION_CHANNEL) {
        throw new GatewayError(403, 'Subagent sessions are read-only');
      }
      return assertFound(await setSessionObjective(tx, profileId, sessionId, objective), 'Session');
    };
    return transaction ? write(transaction) : this.store.transaction(profileId, write);
  }

  /** Used by the agent after the first exchange; a session already named is left alone. */
  async nameIfUnnamed(profileId: string, sessionId: string, title: string) {
    await this.store.transaction(profileId, async (tx) => {
      const current = await findSession(tx, profileId, sessionId);

      if (!current || current.title) {
        return;
      }

      const named = await renameSession(tx, profileId, sessionId, title.slice(0, 160));

      if (named) {
        await recordEvent(tx, this.clock, profileId, 'session.renamed', named);
      }
    });
  }

  /**
   * The one session a pair of agents shares, found or opened on the called profile's side, so
   * colleagues keep continuity instead of restarting at every request. It is a session of this
   * profile like any other: the peer cannot read it, and `peerProfileId` is not writable
   * through the public session input, so only a peer call can open one.
   */
  async peerSession(
    profileId: string,
    peerProfileId: string,
    title: string,
    transaction?: Queryable,
  ) {
    const open = async (tx: Queryable) => {
      const existing = await findPeerSession(tx, profileId, peerProfileId);

      if (existing) {
        return existing;
      }

      await this.profiles.profile(profileId, tx);

      const session: Session = {
        ...sessionSchema.parse({ title, channel: AGENT_SESSION_CHANNEL }),
        // A peer session is named by the pair it belongs to, never by the agent.
        title,
        id: randomUUID(),
        profileId,
        peerProfileId,
        protection: 'ask',
        createdAt: nowIso(this.clock),
      };

      await insertSession(tx, session);
      await recordEvent(tx, this.clock, profileId, 'session.created', session);

      return session;
    };

    return transaction ? open(transaction) : this.store.transaction(profileId, open);
  }

  /**
   * Where the agent looks back on its turns and says what it kept. Opened on the first look, and
   * the public session input cannot create another.
   */
  async learningSession(profileId: string) {
    return this.ownSession(profileId, LEARNING_SESSION_CHANNEL, 'Learning');
  }

  async learningThread(profileId: string) {
    await this.profiles.profile(profileId);
    const session = await findOwnSession(this.store.db, profileId, LEARNING_SESSION_CHANNEL);
    return { sessionId: session?.id ?? null };
  }

  private async ownSession(profileId: string, channel: string, title: string) {
    return this.store.transaction(profileId, async (tx) => {
      const existing = await findOwnSession(tx, profileId, channel);

      if (existing) {
        return existing;
      }

      await this.profiles.profile(profileId, tx);

      const session: Session = {
        title,
        channel,
        id: randomUUID(),
        profileId,
        protection: 'ask',
        createdAt: nowIso(this.clock),
      };

      await insertSession(tx, session);
      await recordEvent(tx, this.clock, profileId, 'session.created', session);

      return session;
    });
  }

  /** Belonging to the profile is a condition of the read, so another profile's session is a 404. */
  async session(profileId: string, sessionId: string, reader: Queryable = this.store.db) {
    return assertFound(await findSession(reader, profileId, sessionId), 'Session');
  }

  async sessions(profileId: string) {
    await this.profiles.profile(profileId);

    return listSessions(this.store.db, profileId);
  }

  /** The list the panel shows: each session with its last message on one line, newest first. */
  async overview(profileId: string) {
    const [list, last] = await Promise.all([
      this.sessions(profileId),
      lastMessages(this.store.db, profileId),
    ]);

    return (
      list
        // The panel lists chats, not internal work or direct channel conversations.
        .filter(
          (session) =>
            session.channel !== LEARNING_SESSION_CHANNEL &&
            session.channel !== TASK_SESSION_CHANNEL &&
            (session.channel === GATEWAY_SESSION_CHANNEL || session.scope !== 'direct'),
        )
        .map((session) => {
          const message = last.get(session.id);

          return message
            ? {
                ...session,
                lastMessage: {
                  role: message.role,
                  text: lastMessageLine(message.content),
                  at: message.createdAt.toISOString(),
                },
              }
            : session;
        })
        .sort((a, b) =>
          ('lastMessage' in a ? a.lastMessage.at : a.createdAt) <
          ('lastMessage' in b ? b.lastMessage.at : b.createdAt)
            ? 1
            : -1,
        )
    );
  }

  /**
   * The pull requests the agent created in this conversation through GitHub's MCP server,
   * however long ago, its subagents' included; one it only read or linked is not among them.
   */
  async pullRequests(profileId: string, sessionId: string) {
    await this.session(profileId, sessionId);

    const pulls = pullLinksIn(await listCreatedPullAnswers(this.store.db, profileId, sessionId));
    const watchers = new Map(
      (await watchersOfSession(this.store.db, profileId, sessionId)).map((watcher) => [
        `https://github.com/${watcher.owner}/${watcher.repo}/pull/${watcher.number}`.toLowerCase(),
        watcher,
      ]),
    );

    return pulls.map((pull) => {
      const watcher = watchers.get(pull.url.toLowerCase());
      if (!watcher) return pull;
      return {
        ...pull,
        watch: {
          status: watcher.status,
          ...(watcher.endedReason && watcher.status === 'unreachable'
            ? { reason: watcher.endedReason.slice(0, 300) }
            : {}),
        },
      };
    });
  }

  /** The tools the agent used in each recent turn here, for the owner's timeline. */
  async timeline(
    profileId: string,
    sessionId: string,
    runIds?: string[],
    options: { brief?: boolean } = {},
  ) {
    await this.session(profileId, sessionId);

    return sessionTimeline(this.store.db, profileId, sessionId, runIds, options);
  }

  /** One tool of a turn here in full, for the timeline that listed it briefly. */
  async toolStep(profileId: string, sessionId: string, runId: string, toolCallId: string) {
    await this.session(profileId, sessionId);
    const step = await sessionToolStep(this.store.db, profileId, sessionId, runId, toolCallId);
    if (!step) throw new GatewayError(404, 'That tool call is not in this conversation');

    return step;
  }

  /**
   * Current uncommitted files, not just the files a tool happened to edit in a recent turn. A
   * worktree where the conversation works comes first: on its machine, or on the gateway. Without
   * one, the project's checkout there: on the gateway, or its one clone known on the machine. A
   * gateway worktree of a conversation now on a machine is read only when named: its tools no
   * longer work there.
   */
  async changes(profileId: string, sessionId: string, input: unknown = {}) {
    const session = await this.session(profileId, sessionId);
    const query = sessionChangesQuerySchema.parse(input);
    const whole = query.whole === 'true';
    // Only this conversation's own worktrees, on the gateway or on its machine, are ever read:
    // the source folder and another conversation's worktree are not reachable from here.
    const place = session.remoteMachineId ?? 'gateway';
    const records = (await this.worktreeRecords(profileId, sessionId)).filter(
      (item) => item.place === place || item.place === 'gateway',
    );
    const here = records.filter((item) => item.place === place);
    if (query.worktree && !records.some((item) => item.name === query.worktree)) {
      throw new GatewayError(404, `Worktree ${query.worktree} not found`);
    }
    if (query.worktree || here.length) {
      const chosen = query.worktree
        ? records.find((item) => item.name === query.worktree)
        : here.length === 1
          ? here[0]
          : undefined;
      if (!chosen) throw new GatewayError(409, 'Choose a worktree to read its changes.');
      if (chosen.place !== 'gateway') {
        return this.machineChanges(
          profileId,
          session,
          chosen.path,
          query.path,
          whole,
          chosen.base,
          query.allowLarge === 'true',
        );
      }
      return checkoutChanges(
        chosen.path,
        query.path,
        whole,
        await worktreeMergeBase(chosen.path, chosen.base),
        query.allowLarge === 'true',
      );
    }
    const folder = query.folder ?? session.folders?.[0];
    if (query.folder && !session.folders?.includes(query.folder)) {
      throw new GatewayError(404, 'That folder is not part of this conversation.');
    }
    if (folder) {
      return session.remoteMachineId
        ? this.machineChanges(
            profileId,
            session,
            folder,
            query.path,
            whole,
            undefined,
            query.allowLarge === 'true',
          )
        : checkoutChanges(folder, query.path, whole, 'HEAD', query.allowLarge === 'true');
    }
    if (session.remoteMachineId && (session.projectId || session.projectIds?.length)) {
      const clone = await cloneOnMachine(this.store.db, profileId, session);
      if (!clone) {
        throw new GatewayError(
          409,
          "Jian does not know a checkout of this project on the conversation's machine yet: ask the agent to clone it there with github_git, or to work in a worktree.",
        );
      }
      return this.machineChanges(
        profileId,
        session,
        clone,
        query.path,
        whole,
        undefined,
        query.allowLarge === 'true',
      );
    }
    if (!session.projectId || session.projectIds?.length) {
      throw new GatewayError(409, 'Choose a conversation with one project to read its changes.');
    }
    const [project] = await this.store.db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, session.projectId), eq(projects.profileId, profileId)))
      .limit(1);
    assertFound(project, 'Project');
    return checkoutChanges(
      await projectCheckout(profileId, session.projectId, sessionId),
      query.path,
      whole,
      'HEAD',
      query.allowLarge === 'true',
    );
  }

  /** Every file of the conversation's worktrees or projects, with the changed ones, to read. */
  async files(profileId: string, sessionId: string): Promise<SessionFiles> {
    const roots = await this.fileRoots(profileId, sessionId);
    return { roots: await Promise.all(roots.map(listRootFiles)) };
  }

  /** One of those files as it is on disk. The root is looked up, never taken as a path. */
  async file(profileId: string, sessionId: string, input: unknown) {
    const query = sessionFileQuerySchema.parse(input);
    const root = (await this.fileRoots(profileId, sessionId)).find(
      (item) => item.id === query.root,
    );
    if (!root) throw new GatewayError(404, 'That folder is not part of this conversation.');
    return readRootFile(root, query.path);
  }

  private async fileRoots(profileId: string, sessionId: string) {
    const session = await this.session(profileId, sessionId);
    return sessionFileRoots(
      this.store.db,
      profileId,
      session,
      await this.worktreeRecords(profileId, sessionId),
    );
  }

  /**
   * A checkout on the conversation's machine, read through its worker. What the machine answered
   * is kept for a poll (see `MachineAnswers`), so `runs` says how the conversation's runs stood.
   */
  private async machineChanges(
    profileId: string,
    session: Session,
    root: string,
    path: string | undefined,
    whole: boolean,
    base?: string,
    allowLarge = false,
  ) {
    const machineId = session.remoteMachineId ?? '';
    const [found] = await this.store.db
      .select({ name: remoteMachines.name, capabilities: remoteMachines.capabilities })
      .from(remoteMachines)
      .where(eq(remoteMachines.id, machineId))
      .limit(1);
    const machine = assertFound(found, 'Remote machine');
    const files = this.machineFiles;
    if (!files) throw new GatewayError(500, 'This gateway cannot reach files on machines.');
    if (!(machine.capabilities ?? []).includes(REMOTE_FILES_CAPABILITY)) {
      throw new GatewayError(
        409,
        `${machine.name} runs a Jian Remote too old to show changes. Update Jian Remote there.`,
      );
    }
    const scope = {
      profileId,
      sessionId: session.id,
      machineId,
      runs: await settledRuns(this.store.db, profileId, session.id),
    };
    const reader = machineReader(root, (op) =>
      this.machineAnswers.answer(scope, op, () => files(profileId, machineId, op)),
    );
    const against = base ? await reader.mergeBase(base) : 'HEAD';
    return readChanges(reader, path, whole, against, allowLarge);
  }

  /** How full this conversation's context is and what its turns have cost, for the owner. */
  async context(profileId: string, sessionId: string) {
    await this.session(profileId, sessionId);
    const profile = await this.profiles.profile(profileId);

    return sessionContext(this.store.db, profileId, sessionId, {
      policy: profile.contextPolicy,
      model: profile.model,
    });
  }

  /** Writes one turn of a conversation the gateway itself is keeping, such as a peer thread. */
  async record(
    profileId: string,
    sessionId: string,
    runId: string,
    role: 'user' | 'assistant',
    content: string,
    call?: { profileId: string; sessionId: string; runId: string },
  ) {
    await this.store.transaction(profileId, (tx) =>
      insertMessage(tx, {
        id: randomUUID(),
        profileId,
        sessionId,
        runId,
        role,
        content,
        ...(call ? { call } : {}),
        createdAt: nowIso(this.clock),
      }),
    );
  }

  async messages(
    profileId: string,
    sessionId: string,
    limit = MESSAGES_PAGE,
    after?: string,
    before?: string,
  ) {
    await this.session(profileId, sessionId);
    const cursor = before ? await messageCursor(this.store.db, sessionId, before) : undefined;

    if (before && !cursor) throw new GatewayError(404, 'That message is not in this conversation');

    return listSessionMessages(this.store.db, sessionId, limit, after, cursor);
  }

  async uncompactedMessages(
    profileId: string,
    sessionId: string,
    afterId?: string,
    afterAt?: string,
    maxBytes?: number,
  ) {
    await this.session(profileId, sessionId);
    return listUncompactedMessages(this.store.db, sessionId, afterId, afterAt, maxBytes);
  }

  /**
   * Replaces the turns up to `upTo` with the record the agent wrote of them. The messages stay
   * in the database and in the panel: what changes is only what a request carries.
   */
  async summarize(
    profileId: string,
    sessionId: string,
    summary: string,
    upTo?: string,
    throughId?: string,
  ) {
    await this.session(profileId, sessionId);

    await writeSessionSummary(this.store.db, sessionId, summary, upTo, throughId);
    // What the summary replaced may have been all a skill or a tool was kept for.
    await compactLoads(this.store.db, sessionId);
  }
}
