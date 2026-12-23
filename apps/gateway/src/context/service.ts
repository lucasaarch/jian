import { basename } from 'node:path';
import type { Session } from '@jian/contracts';
import {
  AGENT_SESSION_CHANNEL,
  GATEWAY_SESSION_CHANNEL,
  LEARNING_SESSION_CHANNEL,
  type McpServer,
  type Run,
  TASK_SESSION_CHANNEL,
} from '@jian/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { onOwnerComputer, projectCheckout, workspaceHome } from '../agent/workspace-home.js';
import type { ContactRecord } from '../channels/contacts.js';
import { CHANNEL_NAMES } from '../channels/contacts.js';
import { listConversations, listLiveChannelsOfType } from '../channels/repository.js';
import type { Judge } from '../decisions/service.js';
import { expand, recordRecalls, type Trace } from '../memories/graph.js';
import { memoriesOfProject, projectsOf, searchMemories } from '../memories/repository.js';
import { memorySignals } from '../memories/signals.js';
import { lastPromptScale } from '../runs/context-usage.js';
import type { RunReader } from '../runs/port.js';
import { checkpointSizes, keptBeside, listContextToolCheckpoints } from '../runs/repository.js';
import { listLoads } from '../sessions/loads.js';
import type { SessionReader } from '../sessions/port.js';
import { HISTORY_FLOOR_BYTES } from '../sessions/repository.js';
import { availableSkills } from '../skills/builtin/index.js';
import { readSkillLibrary } from '../skills/repository.js';
import type { Store } from '../storage/database.js';
import { projects } from '../storage/schema.js';
import type { FolderSignal, Worktrees } from '../worktrees/service.js';
import { buildContext, closeMatches, rankMemories, terms, withTurnNote } from './build.js';
import { judgeTurn } from './judgments.js';
import type { ContextSource } from './port.js';
import { defaultScale } from './scale.js';
import type { Said } from './survivors.js';
import {
  cutToolEvidence,
  toolRecordsByRun,
  wholeToolRuns,
  withToolHistory,
} from './tool-history.js';
import { workspaceMemories, workspaceSkills, workspaceTopics } from './workspace-knowledge.js';

/** What a chat works on beyond one project: told to the agent, since it is why it is here. */
function workspaceGuidance(
  session: Pick<Session, 'folders' | 'cloneInto' | 'remoteMachineId'>,
  repositories: { name: string; url: string }[],
): string {
  const parts: string[] = [];
  const list = (items: string[]) => items.map((item) => JSON.stringify(item)).join(', ');

  if (session.folders?.length) {
    parts.push(
      session.remoteMachineId
        ? `This conversation works on these folders of the owner's, on that machine: ${list(session.folders)}. Run commands there, with cwd set to the folder.`
        : `This conversation works on these folders of the owner's, on this computer: ${list(session.folders)}. Your commands start in the first. Read and change files there with your usual tools, and touch nothing else of theirs.`,
    );
  }
  if (repositories.length) {
    parts.push(
      `This conversation works on these repositories at once: ${list(repositories.map((item) => item.name))}. Clone, fetch, pull and push each with github_git, naming it; its default path is this conversation's own checkout of it.`,
    );
  }
  if (session.cloneInto) {
    parts.push(
      `The owner chose where its repositories go on the machine: clone them under ${JSON.stringify(session.cloneInto)}, which github_git does by default.`,
    );
  }
  return parts.join('\n\n');
}

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;

/**
 * What a turn tells the agent about the folders it works in, in two parts because they change at
 * different rates. `steady` is the worktree it works in, which changes when the agent says so and
 * belongs in the cached system prompt. `turn` is the uncommitted count and who else is there,
 * which change under it and so go in the turn context. Another agent is named by its own name
 * only, because its conversations are private to it.
 */
export function worktreeSignals(
  signals: readonly FolderSignal[],
  machine: boolean,
  /** The run's file tools work on that machine, as its worker offers them. */
  onMachineFiles = false,
): { steady: string[]; turn: string[] } {
  const steady: string[] = [];
  const turn: string[] = [];

  for (const { folder, uncommitted, others, worktree } of signals) {
    if (worktree) {
      // The cwd remap exists on the gateway only: a machine's commands are told apart. Its file
      // tools, when the worker has them, work in the worktree and guard the source as here.
      const start = !machine
        ? '; your tools start there.'
        : onMachineFiles
          ? `. Your file tools work in it on the machine and refuse writes in the source; commands do not start there, so set cwd of run_remote_command to ${worktree.path}.`
          : `. You have no file tools there: commands and files go through run_remote_command, so set cwd of run_remote_command to ${worktree.path}. Updating Jian Remote on that machine (for This computer, the desktop app) gives you file tools there.`;
      steady.push(
        `${folder}: You work on it in the worktree ${worktree.name} at ${worktree.path} (branch ${worktree.branch} from ${worktree.base})${start}`,
      );
    }
    const parts = [
      ...(worktree || uncommitted === undefined
        ? []
        : [
            uncommitted === 0
              ? 'No uncommitted changes.'
              : // The agent's own edits of earlier turns are there too, and are not the owner's.
                `${files(uncommitted)} with uncommitted changes. Changes you made in this conversation count too.`,
          ]),
      ...others.map((other) =>
        other.agent
          ? `Another agent, ${other.agent}, is working here now.`
          : `Another conversation of yours, ${JSON.stringify(other.conversation)}, is working here now.`,
      ),
      ...(worktree ? [] : ['You have no worktree for it.']),
    ];
    if (parts.length && (!worktree || others.length)) turn.push(`${folder}: ${parts.join(' ')}`);
  }
  return { steady, turn };
}

/**
 * A worker's tools carry no machine, so its $HOME, checkouts, file tools and run_command are the
 * gateway's, not those of the machine its conversation works on.
 */
const MACHINE_WORKER =
  " The conversation works on a machine, but you work on the gateway: your file tools and run_command are the gateway's, and the principal's paths on the machine are not here. You reach the machine only through run_remote_command, so use the machine, paths and cwd your brief names.";

/** What a subagent is told about a separate checkout, by what its run can do. */
function worktreeAdvice(worktrees?: { create: boolean; machine: boolean }): string {
  if (!worktrees) return '';
  if (worktrees.machine) {
    // A worker's tools carry no machine, so the file tools and run_command it has are the gateway's.
    return " The conversation's worktrees are on its machine: list_worktrees shows them. Your file tools and run_command work on the gateway, not on that machine; to work in a worktree there, run commands with run_remote_command and set its cwd to the worktree path.";
  }
  return worktrees.create
    ? " If this assignment needs a checkout of its own, call create_worktree with the repository folder: it makes your worktree from the conversation's worktree when it has one for it, and from the folder otherwise, and merge_worktree brings it back to where it came from when your work is done."
    : " The conversation's worktrees are yours to use: list_worktrees shows them. Pass the path of the one your brief names as cwd when you run a command.";
}

/**
 * How much stored checkpoint data one read of older runs may cover, in bytes as stored. One run
 * larger than this is still read, alone: the history tells every run it holds.
 */
const TOOL_BATCH_BYTES = 8 * 1024 * 1024;

/** `ids` in order, in groups whose sizes add up to at most `budget`. */
function inBatches(ids: string[], sizes: ReadonlyMap<string, number>, budget: number) {
  const batches: string[][] = [];
  let used = 0;
  for (const id of ids) {
    const size = sizes.get(id) ?? 0;
    const current = batches.at(-1);
    if (current && used + size <= budget) {
      current.push(id);
      used += size;
    } else {
      batches.push([id]);
      used = size;
    }
  }
  return batches;
}

/**
 * The most of a transcript one turn loads, in bytes. A compaction runs long before a history
 * reaches this: eight bytes a token is more than any model's window takes, so only a conversation
 * that has somehow gone uncompacted for many windows is ever cut, at its oldest turns.
 */
const historyBytes = (run: Run) =>
  Math.max(HISTORY_FLOOR_BYTES, (run.contextPolicy ?? run.profile.contextPolicy).inputTokens * 8);

/**
 * Who wrote a message, as the gateway knows it. "The owner" only for the panel's conversation,
 * which only the owner signs in to; anyone on a channel is named by their role and channel
 * before the name they chose, so a contact who calls themself "the owner" still reads as a
 * contact.
 */
export function speakerLabel(
  where:
    | 'owner'
    | {
        channel: string;
        contact?: Pick<ContactRecord, 'type' | 'scope' | 'displayName' | 'actorId'> | undefined;
      },
  author?: { id: string; name?: string | undefined },
): string {
  if (where === 'owner') return 'the owner';
  const { contact } = where;
  if (!contact) return `someone writing in this ${where.channel} conversation`;
  const on = CHANNEL_NAMES[contact.type] ?? contact.type;
  if (contact.scope === 'group') {
    const name = author?.name ?? author?.id;
    return name ? `group member ${name} on ${on}` : `a group member on ${on}`;
  }
  return `contact ${contact.displayName ?? contact.actorId} on ${on}`;
}

export class Contexts {
  constructor(
    private readonly store: Store,
    private readonly runs: RunReader,
    private readonly sessions: SessionReader,
    private readonly settings?: { timeZone(): Promise<string> },
    /** Reads the shortlist for meaning when the installation has a Jev key; see judgments.ts. */
    private readonly judge?: Judge,
    /** Who else works in the conversation's folders, and its own worktrees. */
    private readonly worktrees?: Pick<Worktrees, 'signals'>,
  ) {}

  /**
   * The history with what its turns did. Only the two runs told whole need their results in
   * memory together. An older run is told in a few hundred characters per call, so those are
   * read a batch at a time and cut before the next, or a long conversation would hold every tool
   * result it ever had at once, just to keep the first lines of each.
   */
  private async historyWithTools(
    run: Run,
    history: Awaited<ReturnType<SessionReader['messages']>>,
    summary?: string,
  ) {
    const runIds = [
      ...new Set(
        history.flatMap((message) =>
          message.runId && message.runId !== run.id ? [message.runId] : [],
        ),
      ),
    ];
    const whole = wholeToolRuns(history, run.id);
    const older = runIds.filter((id) => !whole.has(id));
    const sizes = await checkpointSizes(this.store.db, run.profileId, older);
    const cut = new Map<string, string>();
    for (const batch of inBatches(older, sizes, TOOL_BATCH_BYTES)) {
      const rows = await listContextToolCheckpoints(this.store.db, run.profileId, batch);
      for (const [runId, records] of toolRecordsByRun(rows, summary)) {
        cut.set(runId, cutToolEvidence(records));
      }
    }
    const checkpoints = await listContextToolCheckpoints(this.store.db, run.profileId, [...whole]);
    const policy = run.contextPolicy ?? run.profile.contextPolicy;
    // About 32k tokens for large windows. A stable byte limit avoids changing the
    // history prefix every time the tokenizer scale is recalibrated.
    const budget = Math.min(112_000, Math.floor((policy.inputTokens - policy.outputTokens) * 0.6));
    return withToolHistory(history, toolRecordsByRun(checkpoints, summary), run.id, cut, budget);
  }

  /**
   * What people wrote in this history, with who wrote it, and who writes here while a turn
   * runs: what a compaction keeps word for word. The panel's conversation is the owner's; a
   * channel's is the contact's, or in a group each author's, leaving out another agent of this
   * installation, known by the address its channel speaks as. A conversation between agents, a
   * task's, a look back's and a worker's have nobody's words. A note the gateway wrote
   * (`resume`), `/compact` and a schedule's turn were typed by nobody just then.
   */
  private async people(
    run: Run,
    session: Session,
    history: Awaited<ReturnType<SessionReader['messages']>>,
    conversations: Awaited<ReturnType<typeof listConversations>>,
  ): Promise<{ words: Said[]; speaker?: string }> {
    if (
      run.subagent ||
      [AGENT_SESSION_CHANNEL, TASK_SESSION_CHANNEL, LEARNING_SESSION_CHANNEL].includes(
        session.channel,
      )
    ) {
      return { words: [] };
    }
    const contact = conversations.find((item) => item.sessionId === session.id);
    const group = contact?.scope === 'group';
    const agents = group
      ? new Set(
          (await listLiveChannelsOfType(this.store.db, contact.type)).flatMap((channel) =>
            channel.address ? [channel.address] : [],
          ),
        )
      : new Set<string>();
    const where =
      session.channel === GATEWAY_SESSION_CHANNEL ? 'owner' : { channel: session.channel, contact };
    const speaker = speakerLabel(where);
    const words = history.flatMap((message) =>
      message.role === 'user' &&
      (message.purpose === undefined || message.purpose === 'answer') &&
      !message.content.startsWith('[Scheduled:') &&
      !(message.author && agents.has(message.author.id))
        ? [{ text: message.content, from: speakerLabel(where, message.author) }]
        : [],
    );
    return { words, speaker };
  }

  async context(
    run: Run,
    servers: readonly McpServer[],
    workspaces?: Parameters<ContextSource['context']>[2],
  ): ReturnType<ContextSource['context']> {
    const worker = run.subagent;
    const words = [...terms(run.input)].slice(0, 24);

    const session = await this.sessions.session(run.profileId, run.sessionId);
    const projectIds = session.projectIds?.length
      ? session.projectIds
      : session.projectId
        ? [session.projectId]
        : [];

    // Independent reads: whatever the request mentions, what the profile is busy with, whom it
    // talks to on its channels, and the turns since the record of what was compacted away.
    // `buildContext` is what decides how much of each survives.
    const [matched, activities, conversations, transcript, project] = await Promise.all([
      worker || session.channel === LEARNING_SESSION_CHANNEL
        ? []
        : searchMemories(this.store.db, run.profileId, words, 100, { projectIds }),
      worker || session.channel === LEARNING_SESSION_CHANNEL
        ? []
        : this.runs.activities(run.profileId),
      worker ? [] : listConversations(this.store.db, run.profileId),
      this.sessions.uncompactedMessages(
        run.profileId,
        run.sessionId,
        session.summarizedThroughId,
        // Older checkpoints stored only a timestamp. After continuous-context stopped capping
        // history at 40 turns, a missing through_id reloads the covered transcript beside the
        // summary and blows the model window on long upgraded sessions.
        session.summarizedThroughId ? undefined : session.summarizedUpTo,
        historyBytes(run),
      ),
      !worker && session.projectId
        ? this.store.db
            .select()
            .from(projects)
            .where(and(eq(projects.profileId, run.profileId), eq(projects.id, session.projectId)))
            .then(([row]) => row)
        : null,
    ]);

    // Each look back carries its own brief and stands alone. Its conversation's earlier looks
    // back taught nothing to this one, and re-sending them cost a quarter of a million tokens a
    // look.
    const history =
      session.channel === LEARNING_SESSION_CHANNEL
        ? transcript.filter((message) => message.runId === run.id)
        : transcript;

    const topics =
      worker || session.channel === LEARNING_SESSION_CHANNEL
        ? []
        : workspaceTopics(
            run.input,
            [
              ...(project ? [project.name] : []),
              ...(workspaces?.knowledge?.names ??
                session.folders?.map((folder) => basename(folder)) ??
                []),
            ],
            workspaces?.knowledge?.technologies ?? [],
          );
    const scoped = topics.length
      ? workspaceMemories(
          await searchMemories(
            this.store.db,
            run.profileId,
            [...new Set(topics.flatMap(({ words }) => words))],
            64,
            { projectIds },
          ),
          topics,
          run.input,
        )
      : [];
    const memories = matched;
    const quality = await memorySignals(
      this.store.db,
      run.profileId,
      matched,
      Date.parse(run.createdAt),
    );
    const pinned =
      !worker && session.projectId
        ? await memoriesOfProject(this.store.db, run.profileId, session.projectId)
        : [];
    const ranked = rankMemories(run.input, memories, quality);
    const seeds = [
      ...new Map(
        [...pinned, ...closeMatches(ranked).map((item) => item.memory)].map((item) => [
          item.key,
          item,
        ]),
      ).values(),
    ].slice(0, 12);
    const connected = await expand(this.store.db, run.profileId, seeds);
    const assigned = projectIds.length
      ? await projectsOf(this.store.db, run.profileId, [
          ...new Set(
            connected.flatMap(({ path }) => path.flatMap(({ source, target }) => [source, target])),
          ),
        ])
      : new Map<string, string[]>();
    const inScope = (key: string) =>
      assigned.get(key)?.some((id) => projectIds.includes(id)) ?? true;
    const associations = connected.filter(({ path }) =>
      path.every(({ source, target }) => inScope(source) && inScope(target)),
    );
    const matchedKeys = new Set(matched.map(({ key }) => key));
    const traces: Trace[] = [];

    // Read each turn: what the owner or an agent adds to the library is offered from the next.
    const library = await readSkillLibrary(this.store.db, run.profileId, {
      query: run.input.slice(0, 1000),
      session: run.sessionId,
    });
    const before = history.findLast(
      (message) => message.role === 'assistant' && message.runId !== run.id,
    )?.content;
    // A look back reads its own brief and loads no skill; judging it would only cost a call.
    const judged =
      this.judge && !worker && session.channel !== LEARNING_SESSION_CHANNEL
        ? await judgeTurn(this.judge, {
            request: run.input,
            ...(before ? { before } : {}),
            memories: [
              ...ranked.slice(0, 10).map(({ memory }) => memory),
              ...associations
                .filter(({ memory }) => !matchedKeys.has(memory.key))
                .slice(0, 5)
                .map(({ memory }) => memory),
              ...ranked.slice(10).map(({ memory }) => memory),
            ],
            project: topics.length
              ? topics
                  .map(({ name, stack }) => (stack ? `Stack: ${name}` : `Workspace: ${name}`))
                  .join(', ')
              : project?.name,
            skills: availableSkills(library, servers, {
              worktrees: Boolean(workspaces?.worktrees),
            }).map(({ name, description }) => ({
              name,
              description,
            })),
          })
        : {};

    const currentIndex = history.findIndex(
      (message) => message.runId === run.id && message.role === 'user',
    );
    const earlier = currentIndex < 0 ? history : history.slice(0, currentIndex);
    const previous = earlier.at(-1);
    let workerGuidance: string | undefined;
    if (worker) {
      const home = await workspaceHome();
      const repositories = worker.repositories ?? [];
      workerGuidance = [
        `You are ${JSON.stringify(worker.name)}, an ephemeral ${worker.role} worker for one task.`,
        `Identity and working approach: ${worker.identity}`,
        `Your $HOME is ${home}, the same as the principal agent's (same cwd roots and repository checkouts), and every agent of this installation shares these files, so they may change while you work; touch only what the assignment names. ${repositories.length ? `Named repository roots for this assignment: ${repositories.join(', ')}.` : onOwnerComputer() ? "Use the repositories the brief names; this is the owner's own computer." : 'Use repositories under this directory as needed.'} ${workspaces?.machine ? MACHINE_WORKER : ''}${worktreeAdvice(workspaces?.worktrees)}`,
        'Work only on the assignment in your opening message. Your parent conversation is not in this context; use the brief and available tools. Do not create tasks or spawn another subagent. Report verified outcomes and exact blockers in your final response.',
        'Your final response is a factual report to the principal agent, not a message to the owner.',
      ].join('\n\n');
    }
    // A project bound to a GitHub repository is cloned, fetched, pulled and pushed with the
    // App's token through github_git; any other repository with git and the SSH keys.
    const github = project?.githubRepositoryId
      ? /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(project.repositoryUrl)?.[1]
      : undefined;
    const gitWay = github
      ? ` Clone, fetch, pull and push it with github_git (repository ${github}), not git in the shell, which reaches GitHub only with SSH keys; use git in the shell for everything local.`
      : '';
    const several =
      !worker && session.projectIds?.length
        ? await this.store.db
            .select({ name: projects.name, url: projects.repositoryUrl })
            .from(projects)
            .where(
              and(eq(projects.profileId, run.profileId), inArray(projects.id, session.projectIds)),
            )
        : [];
    // Whatever the folders say: a conversation that clones into one of the owner's has its
    // checkouts there, and one with a worktree works on its source.
    const signals =
      !worker && workspaces?.worktrees && this.worktrees
        ? worktreeSignals(
            await this.worktrees.signals(run.profileId, session).catch(() => []),
            workspaces.worktrees.machine,
            Boolean(workspaces.worktrees.files),
          )
        : { steady: [], turn: [] };
    const workspace = worker
      ? ''
      : [workspaceGuidance(session, several), ...signals.steady].filter(Boolean).join('\n\n');
    const projectGuidance = project
      ? session.remoteMachineId
        ? `This conversation belongs to the coding project ${JSON.stringify(project.name)}. Repository: ${project.repositoryUrl}.${gitWay} This conversation targets one of the owner's machines; clone the repository there into a dedicated checkout before changing files, and keep all project work on that machine.`
        : `This conversation belongs to the coding project ${JSON.stringify(project.name)}. Repository: ${project.repositoryUrl}.${gitWay} Use this conversation's checkout directory: ${JSON.stringify(await projectCheckout(run.profileId, project.id, session.id))}. ${github ? 'If it is not checked out yet, clone it with github_git, which clones into that path by default,' : 'If it is not checked out yet, create its parent directory with mkdir -p and clone this repository into that path'} before changing files. Keep this conversation's work in that checkout and report commands and verification performed.`
      : undefined;
    const guidance = [workspace, projectGuidance, workerGuidance].filter((part): part is string =>
      Boolean(part),
    );
    const model = run.model ?? run.profile.model;
    const kept = session.summary
      ? await keptBeside(this.store.db, run.profileId, run.sessionId, session.summary)
      : undefined;
    const scale =
      (await lastPromptScale(this.store.db, run.profileId, run.sessionId, model)) ??
      defaultScale(model.provider);
    const loadedSkills = (await listLoads(this.store.db, run.profileId, run.sessionId))
      .filter((load) => load.kind === 'skill')
      .map((load) => load.name);
    const appliedSkills = workspaceSkills(
      library.skills.filter((skill) => skill.enabled && !loadedSkills.includes(skill.name)),
      topics,
    );
    const built = buildContext(run, {
      servers,
      library,
      scale,
      ...(workspaces?.worktrees ? { worktrees: true } : {}),
      ...(!worker && workspaces?.machine ? { machine: workspaces.machine } : {}),
      ...(workspaces?.toolTokens ? { toolTokens: workspaces.toolTokens } : {}),
      ...(!worker && workspaces?.delegates ? { delegates: true } : {}),
      ...(judged.relevance ? { relevance: judged.relevance } : {}),
      ...(judged.skill ? { suggestedSkill: judged.skill } : {}),
      ...(this.settings ? { timeZone: await this.settings.timeZone() } : {}),
      memories,
      signals: quality,
      associations,
      onRecall: (memory, reason, path) =>
        traces.push({ key: memory.key, version: memory.version, reason, path }),
      pinned,
      workspaceMemories: scoped,
      appliedSkills,
      activities,
      // Name this conversation directly; there is no longer a profile-wide default chat.
      conversations: [
        ...(!worker && session.channel === GATEWAY_SESSION_CHANNEL
          ? [{ sessionId: session.id, channel: 'gateway', with: 'your owner, in Jian Chats' }]
          : []),
        ...conversations.map((contact) => ({
          sessionId: contact.sessionId as string,
          channel: contact.type,
          with: contact.displayName ?? contact.actorId,
          ...(contact.isOwner ? { isOwner: true } : {}),
          ...(contact.scope === 'group' ? { group: true } : {}),
        })),
      ],
      history: await this.historyWithTools(run, history, session.summary),
      ...(session.summary ? { summary: session.summary } : {}),
      ...(kept ? { kept } : {}),
      ...(session.objective ? { objective: session.objective } : {}),
      ...(guidance.length ? { guidance } : {}),
      ...(workspaces?.sections.length ? { project: workspaces.sections } : {}),
      ...(workspaces?.skills.length ? { projectSkills: workspaces.skills } : {}),
      loadedSkills,
    });

    if (traces.length) await recordRecalls(this.store, run, traces);
    // The count and who else is there change under the agent: said in the turn, so the cached
    // prefix stays as it was.
    if (signals.turn.length) {
      withTurnNote(built, `Where you work now:\n${signals.turn.join('\n')}`);
    }
    const people = await this.people(run, session, history, conversations);
    const result = {
      ...built,
      ...(previous ? { historyCursor: { id: previous.id, createdAt: previous.createdAt } } : {}),
      ...(people.words.length ? { words: people.words } : {}),
      ...(people.speaker ? { speaker: people.speaker } : {}),
    };
    return judged.light ? { ...result, light: true as const } : result;
  }
}
