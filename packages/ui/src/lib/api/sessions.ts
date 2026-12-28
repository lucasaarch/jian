import { type Client, profile } from './params';
import { GatewayAnswer, result } from './result';
import type {
  ArtifactFolder,
  ArtifactFolders,
  DeckExport,
  DeckExportQuery,
  DeckSlidesEdit,
  MediaUpload,
  ModelSelection,
  ProfileArtifact,
  ProjectChoice,
  ProtectionMode,
  RequestBody,
  SessionArtifact,
  SessionArtifactVersion,
  SessionChanges,
  SessionFile,
  SessionFiles,
} from './types';

/**
 * Gateways, by origin, that refused a page `limit` on messages: they predate it, validate the
 * query strictly, and answer their latest 100 when asked for none. Asked once, then not again.
 */
const unlimited = new Set<string>();

/**
 * Gateways, by origin, that refused a brief timeline: they predate it and validate the query
 * strictly. Asked once, then given what they always gave, every tool whole.
 */
const unbriefed = new Set<string>();

/**
 * Sessions, messages and execution history. Gateway chats are owner-written; channel
 * conversations belong to the channel they came through. `origin` names the gateway, for what
 * the panel learns about what it accepts.
 */
export const sessionCalls = (client: Client, origin = '') => ({
  media: (profileId: string, mediaId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/media/{mediaId}', {
        params: { path: { profileId, mediaId } },
      }),
    ),
  learningSettings: (profileId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/learning/settings', { params: profile(profileId) }),
    ),
  setLearningSettings: (profileId: string, body: RequestBody<'setLearningSettings'>) =>
    result(
      client.PUT('/v1/profiles/{profileId}/learning/settings', {
        params: profile(profileId),
        body,
      }),
    ),
  learningReviews: (profileId: string, before?: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/learning/reviews', {
        params: { path: { profileId }, query: { before } },
      }),
    ),
  reviewHistory: (profileId: string, sessionId: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/learning/history', {
        params: profile(profileId),
        body: { sessionId },
      }),
    ),
  archiveSkill: (profileId: string, name: string, body: RequestBody<'archiveSkill'>) =>
    result(
      client.PUT('/v1/profiles/{profileId}/skills/{name}/archive', {
        params: { path: { profileId, name } },
        body,
      }),
    ),
  skillVersions: (profileId: string, name: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/skills/{name}/versions', {
        params: { path: { profileId, name } },
      }),
    ),
  restoreSkill: (profileId: string, name: string, version: number, expectedVersion: number) =>
    result(
      client.POST('/v1/profiles/{profileId}/skills/{name}/restore', {
        params: { path: { profileId, name } },
        body: { version, expectedVersion },
      }),
    ),
  learningThread: (profileId: string) =>
    result(client.GET('/v1/profiles/{profileId}/learning-session', { params: profile(profileId) })),
  sessions: (profileId: string) =>
    result(client.GET('/v1/profiles/{profileId}/sessions', { params: profile(profileId) })),
  session: (profileId: string, sessionId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  projects: (profileId: string) =>
    result(client.GET('/v1/profiles/{profileId}/projects', { params: profile(profileId) })),
  /** This agent's project for a repository: opened the first time, the same one after. */
  ensureProject: (profileId: string, input: ProjectChoice) =>
    result(
      client.POST('/v1/profiles/{profileId}/projects', {
        params: profile(profileId),
        body: input,
      }),
    ),
  /** A chat, and what it works on: see `workspaceInput`. */
  createGatewaySession: (profileId: string, workspace: RequestBody<'createGatewaySession'> = {}) =>
    result(
      client.POST('/v1/profiles/{profileId}/gateway-sessions', {
        params: profile(profileId),
        body: workspace,
      }),
    ),
  setSessionPin: (profileId: string, sessionId: string, pinned: boolean) =>
    result(
      client.PUT('/v1/profiles/{profileId}/sessions/{sessionId}/pin', {
        params: { path: { profileId, sessionId } },
        body: { pinned },
      }),
    ),
  renameSession: (profileId: string, sessionId: string, title: string) =>
    result(
      client.PATCH('/v1/profiles/{profileId}/sessions/{sessionId}', {
        params: { path: { profileId, sessionId } },
        body: { title },
      }),
    ),
  /**
   * The conversation's latest messages, or the page just before one of them. A gateway that
   * refuses `limit` is asked again without it, and gives its usual page, which a reader takes as
   * it would any other.
   */
  messages: async (
    profileId: string,
    sessionId: string,
    page: { before?: string; limit?: number } = {},
  ) => {
    const read = (query: { before?: string; limit?: number }) =>
      result(
        client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/messages', {
          params: { path: { profileId, sessionId }, query },
        }),
      );
    const { limit, ...whole } = page;
    if (limit === undefined || unlimited.has(origin)) return read(whole);
    try {
      return await read(page);
    } catch (failure) {
      if (!(failure instanceof GatewayAnswer) || failure.status !== 400) throw failure;
      const answer = await read(whole);
      // Only once the same read without it worked: the refusal was of the limit, not the page.
      unlimited.add(origin);
      return answer;
    }
  },
  deleteSession: (profileId: string, sessionId: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/sessions/{sessionId}', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  send: (
    profileId: string,
    sessionId: string,
    text: string,
    mediaIds: string[] = [],
    // Each press is a new message; the key only stops one request from landing twice, and
    // a message sent again after a failure keeps its own.
    requestKey: string = crypto.randomUUID(),
    replyToId?: string,
  ) =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/messages', {
        params: { path: { profileId, sessionId } },
        body: {
          text,
          requestKey,
          ...(replyToId ? { replyToId } : {}),
          ...(mediaIds.length ? { mediaIds } : {}),
        },
      }),
    ),
  /** Null puts the conversation back on the profile's model defaults. */
  react: (profileId: string, sessionId: string, messageId: string, emoji: string | null) =>
    result(
      client.PUT('/v1/profiles/{profileId}/sessions/{sessionId}/messages/{messageId}/reaction', {
        params: { path: { profileId, sessionId, messageId } },
        body: { emoji },
        signal: AbortSignal.timeout(15_000),
      }),
    ),
  setSessionModel: (profileId: string, sessionId: string, model: ModelSelection | null) =>
    result(
      client.PUT('/v1/profiles/{profileId}/sessions/{sessionId}/model', {
        params: { path: { profileId, sessionId } },
        body: { model },
      }),
    ),
  setSessionProtection: (profileId: string, sessionId: string, protection: ProtectionMode) =>
    result(
      client.PUT('/v1/profiles/{profileId}/sessions/{sessionId}/protection', {
        params: { path: { profileId, sessionId } },
        body: { protection },
      }),
    ),
  setGatewaySessionTarget: (
    profileId: string,
    sessionId: string,
    target: RequestBody<'setGatewaySessionTarget'>,
  ) =>
    result(
      client.PUT('/v1/profiles/{profileId}/sessions/{sessionId}/target', {
        params: { path: { profileId, sessionId } },
        body: target,
      }),
    ),
  upload: (profileId: string, sessionId: string, file: MediaUpload) =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/media', {
        params: { path: { profileId, sessionId } },
        body: file,
      }),
    ),
  /** How full the conversation's context is and what its turns have cost. */
  context: (profileId: string, sessionId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/context', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  /** The pull requests the agent and its subagents created in a conversation, however long ago. */
  sessionPulls: (profileId: string, sessionId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/pull-requests', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  /** The commands the agent runs in the background for a conversation, running and ended. */
  sessionProcesses: (profileId: string, sessionId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/processes', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  stopSessionProcess: (profileId: string, sessionId: string, processId: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/processes/{processId}/stop', {
        params: { path: { profileId, sessionId, processId } },
      }),
    ),
  /** The ports of the server open on a computer for this conversation, as of now. */
  sessionForwards: (profileId: string, sessionId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/forwards', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  /** Stops a forward: its connections close and the computer frees the port. */
  closeForward: (profileId: string, forwardId: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/forwards/{forwardId}', {
        params: { path: { profileId, forwardId } },
      }),
    ),
  /** The conversation's isolated checkouts, and where each stands against the folder it came from. */
  sessionWorktrees: (profileId: string, sessionId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/worktrees', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  /** The four below ask the agent, which does the work: the answer is the run that was started. */
  mergeSessionWorktree: (profileId: string, sessionId: string, name: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/worktrees/{name}/merge', {
        params: { path: { profileId, sessionId, name } },
      }),
    ),
  updateSessionWorktree: (
    profileId: string,
    sessionId: string,
    name: string,
    strategy: 'merge' | 'rebase' = 'merge',
  ) =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/worktrees/{name}/update', {
        params: { path: { profileId, sessionId, name } },
        body: { strategy },
      }),
    ),
  openWorktreePullRequest: (profileId: string, sessionId: string, name: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/worktrees/{name}/pull-request', {
        params: { path: { profileId, sessionId, name } },
      }),
    ),
  /** Removes the folder at once and keeps the branch; the gateway refuses while the agent is working. */
  discardSessionWorktree: (profileId: string, sessionId: string, name: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/sessions/{sessionId}/worktrees/{name}', {
        params: { path: { profileId, sessionId, name } },
      }),
    ),
  /**
   * The tools of the turns named, however old; with none named, of the latest turns. `brief`
   * asks for each tool as a list shows it, cut where it is long and marked so: `toolStep` reads
   * one whole. A gateway that refuses it is asked again without, and gives every tool whole.
   */
  timeline: async (
    profileId: string,
    sessionId: string,
    runs?: string[],
    options: { brief?: boolean } = {},
  ) => {
    const read = (brief: boolean) =>
      result(
        client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/timeline', {
          params: {
            path: { profileId, sessionId },
            query: {
              ...(runs?.length ? { runs: runs.join(',') } : {}),
              ...(brief ? { brief: '1' as const } : {}),
            },
          },
        }),
      );
    if (!options.brief || unbriefed.has(origin)) return read(false);
    try {
      return await read(true);
    } catch (failure) {
      if (!(failure instanceof GatewayAnswer) || failure.status !== 400) throw failure;
      const answer = await read(false);
      // Only once the same read without it worked: the refusal was of `brief`, not the turns.
      unbriefed.add(origin);
      return answer;
    }
  },
  /**
   * One tool of the conversation whole, for a step a brief timeline cut: by its turn and the id
   * its model gave the call, which another turn may have used too.
   */
  toolStep: (profileId: string, sessionId: string, runId: string, toolCallId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/runs/{runId}/steps/{toolCallId}', {
        params: { path: { profileId, sessionId, runId, toolCallId } },
      }),
    ),
  /**
   * A project's working-tree changes; pass a listed path to read that file's diff, and `whole` for
   * the file as it is now beside it.
   */
  sessionChanges: (
    profileId: string,
    sessionId: string,
    path?: string,
    whole?: boolean,
    worktree?: string,
    folder?: string,
    allowLarge?: boolean,
  ): Promise<SessionChanges> =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/changes', {
        params: {
          path: { profileId, sessionId },
          ...(path || worktree || folder
            ? {
                query: {
                  ...(path ? { path } : {}),
                  ...(path && whole ? { whole: 'true' as const } : {}),
                  ...(path && allowLarge ? { allowLarge: 'true' as const } : {}),
                  ...(worktree ? { worktree } : {}),
                  ...(folder ? { folder } : {}),
                },
              }
            : {}),
        },
      }),
    ),
  /** Every file of the conversation's projects or worktrees on the gateway, to read only. */
  sessionFiles: (profileId: string, sessionId: string): Promise<SessionFiles> =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/files', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  /** One of those files as it is on disk now; `root` is a root's id from the listing. */
  sessionFile: (
    profileId: string,
    sessionId: string,
    root: string,
    path: string,
  ): Promise<SessionFile> =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/files/content', {
        params: { path: { profileId, sessionId }, query: { root, path } },
      }),
    ),
  /** What the agent made in the conversation, the one changed last first. */
  sessionArtifacts: (profileId: string, sessionId: string): Promise<SessionArtifact[]> =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/artifacts', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  /**
   * Every Artifact of the agent, across its conversations, the one changed last first and a
   * page at a time: `before` is the cursor the page before answered. `folder` is one of the
   * owner's folders; `project` what nobody moved out of a project's conversations, or with
   * `none` out of those in no project.
   */
  profileArtifacts: (
    profileId: string,
    wanted: {
      q?: string;
      type?: SessionArtifact['type'];
      before?: string;
      folder?: string;
      project?: string;
      pinned?: 'true' | 'false';
      limit?: number;
    } = {},
  ): Promise<{ items: ProfileArtifact[]; nextCursor: string | null }> =>
    result(
      client.GET('/v1/profiles/{profileId}/session-artifacts', {
        params: { path: { profileId }, query: wanted },
      }),
    ),
  /**
   * How the owner keeps one on their page of them, with no new version: its name, its pin, and
   * the folder of theirs it is in (`null` for where it started).
   */
  updateSessionArtifact: (
    profileId: string,
    sessionId: string,
    artifactId: string,
    change: { title?: string; pinned?: boolean; folderId?: string | null },
  ): Promise<SessionArtifact> =>
    result(
      client.PATCH('/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}', {
        params: { path: { profileId, sessionId, artifactId } },
        body: change,
      }),
    ),
  /** A copy of one in the same conversation: private, unpinned, its latest version alone. */
  duplicateSessionArtifact: (
    profileId: string,
    sessionId: string,
    artifactId: string,
  ): Promise<SessionArtifact> =>
    result(
      client.POST(
        '/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}/duplicate',
        { params: { path: { profileId, sessionId, artifactId } } },
      ),
    ),
  /** The owner's folders of Artifacts, and the projects that hold what nobody moved. */
  artifactFolders: (profileId: string): Promise<ArtifactFolders> =>
    result(client.GET('/v1/profiles/{profileId}/artifact-folders', { params: profile(profileId) })),
  createArtifactFolder: (profileId: string, name: string): Promise<ArtifactFolder> =>
    result(
      client.POST('/v1/profiles/{profileId}/artifact-folders', {
        params: profile(profileId),
        body: { name },
      }),
    ),
  renameArtifactFolder: (
    profileId: string,
    folderId: string,
    name: string,
  ): Promise<ArtifactFolder> =>
    result(
      client.PATCH('/v1/profiles/{profileId}/artifact-folders/{folderId}', {
        params: { path: { profileId, folderId } },
        body: { name },
      }),
    ),
  /** Only the folder: what it held goes back under the project of its conversation. */
  deleteArtifactFolder: (profileId: string, folderId: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/artifact-folders/{folderId}', {
        params: { path: { profileId, folderId } },
      }),
    ),
  /** Gone for good, with every version it had and its public link. */
  deleteSessionArtifact: (profileId: string, sessionId: string, artifactId: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}', {
        params: { path: { profileId, sessionId, artifactId } },
      }),
    ),
  /** One version of one of them, which never changes once made. */
  sessionArtifactVersion: (
    profileId: string,
    sessionId: string,
    artifactId: string,
    version: number,
  ): Promise<SessionArtifactVersion> =>
    result(
      client.GET(
        '/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}/versions/{version}',
        { params: { path: { profileId, sessionId, artifactId, version } } },
      ),
    ),
  /**
   * A deck's version drawn into a file by the gateway, in base64: every slide as a PDF or a
   * PowerPoint file, or the one `slide` numbers from 1 as a picture. Only a server draws one.
   */
  exportSessionArtifact: (
    profileId: string,
    sessionId: string,
    artifactId: string,
    version: number,
    wanted: DeckExportQuery,
  ): Promise<DeckExport> =>
    result(
      client.GET(
        '/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}/versions/{version}/export',
        { params: { path: { profileId, sessionId, artifactId, version }, query: wanted } },
      ),
    ),
  /** Public gives it a link anyone can open; private ends that link. Only a server offers it. */
  setSessionArtifactVisibility: (
    profileId: string,
    sessionId: string,
    artifactId: string,
    visibility: SessionArtifact['visibility'],
  ): Promise<SessionArtifact> =>
    result(
      client.PATCH('/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}', {
        params: { path: { profileId, sessionId, artifactId } },
        body: { visibility },
      }),
    ),
  /** The password its public link asks for; `null` lets anyone with the link open it again. */
  setSessionArtifactPassword: (
    profileId: string,
    sessionId: string,
    artifactId: string,
    password: string | null,
  ): Promise<SessionArtifact> =>
    result(
      client.PATCH('/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}', {
        params: { path: { profileId, sessionId, artifactId } },
        body: { password },
      }),
    ),
  /**
   * What the owner edited by hand, kept as a new version of theirs made from the version they
   * were editing: a page whole, or the one slide of a deck that `slide` numbers from 1. Saves
   * that carry one `editKey` are one stretch of editing: the gateway keeps them as one version.
   */
  editSessionArtifact: (
    profileId: string,
    sessionId: string,
    artifactId: string,
    edit: { version: number; content: string; slide?: number; editKey?: string },
  ): Promise<SessionArtifact> =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}/versions', {
        params: { path: { profileId, sessionId, artifactId } },
        body: edit,
      }),
    ),
  /** The owner's change to a deck's slides, a new version as an edit is. */
  editDeckSlides: (
    profileId: string,
    sessionId: string,
    artifactId: string,
    change: DeckSlidesEdit,
  ): Promise<SessionArtifact> =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/artifacts/{artifactId}/slides', {
        params: { path: { profileId, sessionId, artifactId } },
        body: change,
      }),
    ),
  people: (profileId: string, sessionId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/people', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  cancelRun: (profileId: string, runId: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/runs/{runId}/cancel', {
        params: { path: { profileId, runId } },
      }),
    ),
  run: (profileId: string, runId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/runs/{runId}', {
        params: { path: { profileId, runId } },
      }),
    ),
  // Each press is its own decision; the key only stops one request from landing twice.
  decideApproval: (profileId: string, runId: string, decision: 'approve' | 'reject') =>
    result(
      client.POST('/v1/profiles/{profileId}/runs/{runId}/approval', {
        params: { path: { profileId, runId } },
        body: { decision, requestKey: crypto.randomUUID() },
      }),
    ),
  /**
   * The turn that failed, run again from where it stopped. The note is the agent's alone: it
   * says no one checked what the failed turn already did, so the agent looks before repeating.
   * One key per failed run, so a second press is the same retry.
   */
  retryRun: (profileId: string, runId: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/runs/{runId}/continue', {
        params: { path: { profileId, runId } },
        body: {
          text: 'The previous turn stopped on an error. Pick up the work where it stopped.',
          requestKey: `retry:${runId}`,
          reconciliation:
            'Not checked: the owner asked to retry after the error. Read the saved checkpoints before repeating anything the failed turn may already have done.',
        },
      }),
    ),
  /** The owner read this chat up to now; said again while it stays on screen. */
  markSessionRead: (profileId: string, sessionId: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/read', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  /** Starts the chat's agent on a pull request's conflicts, from a brief the chat does not show. */
  fixGithubConflicts: (
    profileId: string,
    sessionId: string,
    { owner, repo, number }: { owner: string; repo: string; number: number },
  ) =>
    result(
      // Picked by name: callers hand over a whole pull request, and the route refuses any
      // property beyond these three.
      client.POST('/v1/profiles/{profileId}/sessions/{sessionId}/github/fix-conflicts', {
        params: { path: { profileId, sessionId } },
        body: { owner, repo, number },
      }),
    ),
  answerRun: (profileId: string, runId: string, text: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/runs/{runId}/answer', {
        params: { path: { profileId, runId } },
        body: { text, requestKey: crypto.randomUUID() },
      }),
    ),
  activities: (profileId: string) =>
    result(client.GET('/v1/profiles/{profileId}/activities', { params: profile(profileId) })),
});
