import { randomBytes, randomUUID } from 'node:crypto';
import {
  ARTIFACT_FILE_FORMATS,
  type ArtifactFolder,
  type ArtifactFolders,
  artifactFileFormats,
  artifactSendSchema,
  artifactShareSchema,
  artifactSourceEditSchema,
  type DeckExport,
  type DeckExportQuery,
  deckExportQuerySchema,
  deckSlideAddSchema,
  deckSlideDeleteSchema,
  deckSlideMoveSchema,
  deckSlidesEditSchema,
  deckSlideUpdateSchema,
  diagramContentSchema,
  EDITABLE_ARTIFACT_TYPES,
  type MediaMime,
  mediaMimeOf,
  type ProfileArtifact,
  PUBLIC_ARTIFACT_FORMATS,
  type PublicArtifactFormat,
  profileArtifactsQuerySchema,
  publicArtifactExportQuerySchema,
  SESSION_ARTIFACT_MAX,
  type SessionArtifact,
  type SessionArtifactAuthor,
  type SessionArtifactType,
  type SessionArtifactVersion,
  sessionArtifactCreateSchema,
  sessionArtifactEditSchema,
  sessionArtifactReadSchema,
  sessionArtifactRevisionSchema,
  sessionArtifactUpdateSchema,
} from '@jian/contracts';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { transform } from 'sucrase';
import type { Clock } from '../core/clock.js';
import { assertFound, GatewayError } from '../core/errors.js';
import { recordEvent } from '../core/events.js';
import { findProfile } from '../profiles/repository.js';
import type { SessionReader } from '../sessions/port.js';
import type { Queryable, Store } from '../storage/database.js';
import { artifactAccess, sessionArtifacts, sessionArtifactVersions } from '../storage/schema.js';
import {
  changedSlides,
  deckContent,
  ownerChangedSlides,
  type SlideChange,
  slidesOf,
} from './deck.js';
import { documentDocx } from './document-export.js';
import { editedSource } from './edits.js';
import { exportDeck, exportDocumentPdf, MIME } from './export.js';
import { createFolder, deleteFolder, listFolders, ownFolder, renameFolder } from './folders.js';
import { pageProfileArtifacts } from './listing.js';
import { hashPassword, issuePass, passOpens, passwordMatches } from './password.js';
import { drawnInTurn, SOURCE_FILES } from './public-files.js';
import { sheetCsv, sheetXlsx } from './sheet-export.js';

/** What a component's frame can hand it; anything else would have to come from the network. */
const IMPORTABLE = new Set(['react', 'react-dom', 'react-dom/client']);

/**
 * A React component as the script its frame runs: JSX and types gone, imports as `require`. It
 * is made again on each read and never stored, so the source stays the one thing kept.
 */
function compiled(content: string): string {
  let code: string;

  try {
    code = transform(content, {
      transforms: ['jsx', 'typescript', 'imports'],
      production: true,
    }).code;
  } catch (error) {
    throw new GatewayError(
      400,
      `The component does not compile: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const foreign = [...code.matchAll(/\brequire\((['"])(.+?)\1\)/g)]
    .map((match) => match[2] as string)
    .find((name) => !IMPORTABLE.has(name));
  if (foreign) {
    throw new GatewayError(
      400,
      `A component can import only react and react-dom, not "${foreign}". Write what it needs in the component itself.`,
    );
  }
  if (!/\bexports\.default\b/.test(code)) {
    throw new GatewayError(400, 'The component must be the default export of its source.');
  }

  return code;
}

/** What a frame is handed for a type: the source itself, but a component compiled. */
const drawn = (type: SessionArtifactType, content: string) =>
  type === 'react' ? compiled(content) : content;

/**
 * A diagram is data its frame draws, not code: checked against its form here, so a line to a
 * node that does not exist is the agent's to fix now rather than missing from the drawing. The
 * owner's own save is checked the same way.
 */
function checkDiagram(content: string): void {
  let given: unknown;
  try {
    given = JSON.parse(content);
  } catch {
    throw new GatewayError(
      400,
      'A diagram is given as JSON: {"nodes": [{"id": "a", "label": "Start"}, …], "edges": [{"from": "a", "to": "b"}, …]}.',
    );
  }
  const checked = diagramContentSchema.safeParse(given);
  const issues = checked.error?.issues ?? [];
  if (issues.length) {
    // A few at once, so a diagram with several wrong ids is mended in one go.
    const told = issues
      .slice(0, 5)
      .map((issue) => `at ${issue.path.join('.') || 'its top'}: ${issue.message}`);
    throw new GatewayError(
      400,
      `The diagram does not fit its form ${told.join('; ')}${issues.length > 5 ? '; and more' : ''}`,
    );
  }
}

/** What the agent gives for a version: which of these it takes depends on the type. */
type Given = {
  content?: string | undefined;
  slides?: string[] | undefined;
};

/**
 * What a version keeps for what the agent gave: a deck its slides, any other type its source.
 * Refused here, where the agent can still fix it, rather than drawn broken for the owner.
 */
function kept(type: SessionArtifactType, given: Given): string {
  if (type === 'deck') {
    if (!given.slides || given.content !== undefined) {
      throw new GatewayError(
        400,
        'A deck is given as `slides`, each a whole HTML page, and takes no `content`.',
      );
    }
    return deckContent(given.slides);
  }
  if (given.content === undefined || given.slides) {
    throw new GatewayError(
      400,
      `A ${type} Artifact is given as \`content\`. Only a deck takes \`slides\`.`,
    );
  }
  drawn(type, given.content);
  if (type === 'diagram') checkDiagram(given.content);
  return given.content;
}

const tooLong = (what: string) =>
  new GatewayError(
    400,
    `${what} would be over ${SESSION_ARTIFACT_MAX.toLocaleString('en')} characters after these edits. Nothing was changed.`,
  );

/** A title as a file is named: words a file system and every chat app take, never empty. */
const fileTitle = (title: string) =>
  title
    .replace(/[^\p{L}\p{N} _-]+/gu, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[\s-]+|[\s-]+$/g, '')
    .slice(0, 80) || 'artifact';

/** What the owner's copy of an Artifact is called after the one it was made from. */
const COPY = ' (copy)';

/** The input each slide tool takes, by what it does to the deck. */
const SLIDE_INPUT = {
  add: deckSlideAddSchema,
  update: deckSlideUpdateSchema,
  delete: deckSlideDeleteSchema,
  move: deckSlideMoveSchema,
};

const recordOf = (row: typeof sessionArtifacts.$inferSelect): SessionArtifact => ({
  id: row.id,
  sessionId: row.sessionId,
  title: row.title,
  type: row.type,
  visibility: row.visibility,
  version: row.version,
  publicPath:
    row.visibility === 'public' && row.publicToken
      ? `/v1/public-artifacts/${row.publicToken}`
      : null,
  passwordProtected: row.publicPassword !== null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

/**
 * What an agent made for the owner to see drawn beside a conversation, with every version it had.
 * Each belongs to the conversation it was made in, and is read and changed only through it. It
 * outlives that conversation: once that is deleted, the owner's page and the same routes still
 * reach it, and no agent's tools do.
 */
export class SessionArtifacts {
  constructor(
    private readonly store: Store,
    private readonly sessions: SessionReader,
    private readonly clock: Clock = Date.now,
    /**
     * A desktop app's own gateway: no link reaches it from outside, so nothing there is made
     * public, and nothing that arrived public in its data is served.
     */
    private readonly local = false,
    /**
     * `JIAN_PUBLIC_URL`, where the internet reaches this gateway's `/v1` routes: what turns a
     * public Artifact's path into a link the agent can hand on. Absent, it has only the path.
     */
    private readonly publicUrl?: string,
  ) {}

  /**
   * `lock` holds the Artifact until the transaction ends. A version made from the one before it,
   * as a deck's is when one slide changes, needs it: two changes at once would otherwise each
   * start from the same slides, and the later would undo the earlier.
   */
  // Null is used only by authenticated library routes. Grants never authorize publishing,
  // delivery, deletion or access to the source conversation.
  private scope(profileId: string | null, sessionId: string, shared = false) {
    if (profileId === null) return undefined;
    const origin = and(
      eq(sessionArtifacts.profileId, profileId),
      eq(sessionArtifacts.sessionId, sessionId),
    );
    return shared
      ? or(
          origin,
          sql`exists(select 1 from artifact_access a join sessions s on s.id=a.session_id
      where a.artifact_id=${sessionArtifacts.id} and s.id=${sessionId} and s.profile_id=${profileId})`,
        )
      : origin;
  }

  private async collaborated(reader: Queryable, id: string) {
    const [grant] = await reader
      .select({ id: artifactAccess.sessionId })
      .from(artifactAccess)
      .where(eq(artifactAccess.artifactId, id))
      .limit(1);
    return !!grant;
  }

  private async checkBase(
    reader: Queryable,
    row: typeof sessionArtifacts.$inferSelect,
    sessionId: string,
    base?: number,
  ) {
    if (
      base !== row.version &&
      (sessionId !== row.sessionId ||
        base !== undefined ||
        (await this.collaborated(reader, row.id)))
    )
      throw new GatewayError(
        409,
        'Read the latest Artifact and pass its version as baseVersion before editing.',
      );
  }

  private async find(
    reader: Queryable,
    profileId: string | null,
    sessionId: string,
    id: string,
    lock = false,
    shared = false,
  ) {
    const query = reader
      .select()
      .from(sessionArtifacts)
      .where(and(eq(sessionArtifacts.id, id), this.scope(profileId, sessionId, shared)))
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);

    return assertFound(row, 'Artifact');
  }

  private async stored(reader: Queryable, artifactId: string, version: number) {
    const [row] = await reader
      .select()
      .from(sessionArtifactVersions)
      .where(
        and(
          eq(sessionArtifactVersions.artifactId, artifactId),
          eq(sessionArtifactVersions.version, version),
        ),
      )
      .limit(1);

    return assertFound(row, 'Artifact version');
  }

  /** A new version beside the ones it had: none is ever changed or removed. */
  private async versioned(
    tx: Queryable,
    current: typeof sessionArtifacts.$inferSelect,
    content: string,
    author: SessionArtifactAuthor,
    title?: string,
    editKey?: string,
    agentId?: string,
  ): Promise<SessionArtifact> {
    const now = new Date(this.clock());
    const [row] = await tx
      .update(sessionArtifacts)
      .set({
        version: sql`${sessionArtifacts.version} + 1`,
        updatedAt: now,
        ...(title ? { title } : {}),
      })
      .where(eq(sessionArtifacts.id, current.id))
      .returning();
    const revised = assertFound(row, 'Artifact');
    await tx.insert(sessionArtifactVersions).values({
      artifactId: revised.id,
      version: revised.version,
      content,
      author,
      agentId,
      ...(editKey ? { editKey } : {}),
      createdAt: now,
    });

    return recordOf(revised);
  }

  /**
   * The same stretch of editing saving again: the latest version's content is replaced. Only the
   * owner's own version with this key is ever replaced, so an agent's version stays as written.
   */
  private async replaced(
    tx: Queryable,
    current: typeof sessionArtifacts.$inferSelect,
    content: string,
  ): Promise<SessionArtifact> {
    const [row] = await tx
      .update(sessionArtifacts)
      .set({ updatedAt: new Date(this.clock()) })
      .where(eq(sessionArtifacts.id, current.id))
      .returning();
    await tx
      .update(sessionArtifactVersions)
      .set({ content })
      .where(
        and(
          eq(sessionArtifactVersions.artifactId, current.id),
          eq(sessionArtifactVersions.version, current.version),
        ),
      );

    return recordOf(assertFound(row, 'Artifact'));
  }

  /** Tells the panel showing this conversation to bring the Artifact forward, as it now is. */
  private shown(tx: Queryable, profileId: string, sessionId: string, artifactId: string) {
    return recordEvent(tx, this.clock, profileId, 'conversation.inspector.focus', {
      sessionId,
      kind: 'artifact',
      artifactId,
    });
  }

  async create(profileId: string, sessionId: string, input: unknown): Promise<SessionArtifact> {
    const data = sessionArtifactCreateSchema.parse(input);
    // Before anything is read or kept: a source that cannot be drawn costs no transaction.
    const content = kept(data.type, data);
    await this.sessions.session(profileId, sessionId);
    const now = new Date(this.clock());

    return this.store.transaction(profileId, async (tx) => {
      const [row] = await tx
        .insert(sessionArtifacts)
        .values({
          id: randomUUID(),
          profileId,
          sessionId,
          authorName: (await findProfile(tx, profileId))?.name,
          title: data.title,
          type: data.type,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      const made = assertFound(row, 'Artifact');
      await tx
        .insert(sessionArtifactVersions)
        .values({ artifactId: made.id, version: 1, content, agentId: profileId, createdAt: now });
      await this.shown(tx, profileId, sessionId, made.id);

      return recordOf(made);
    });
  }

  /** The agent's new version of one: the whole content again, or every slide of a deck. */
  async revise(profileId: string, sessionId: string, input: unknown): Promise<SessionArtifact> {
    const data = sessionArtifactRevisionSchema.parse(input);

    return this.store.transaction(profileId, async (tx) => {
      const current = await this.find(tx, profileId, sessionId, data.artifactId, true, true);
      await this.checkBase(tx, current, sessionId, data.baseVersion);
      const revised = await this.versioned(
        tx,
        current,
        kept(current.type, data),
        'agent',
        data.title,
        undefined,
        profileId,
      );
      await this.shown(tx, profileId, sessionId, revised.id);

      return revised;
    });
  }

  /**
   * The agent's change to one slide of a deck, or to where one stands: a new version holding
   * every slide, made from the latest. Answers how many slides the deck then has.
   */
  async changeSlide(
    profileId: string,
    sessionId: string,
    op: keyof typeof SLIDE_INPUT,
    input: unknown,
  ): Promise<SessionArtifact & { slides: number }> {
    const { artifactId, baseVersion, ...change } = SLIDE_INPUT[op].parse(input);

    return this.store.transaction(profileId, async (tx) => {
      const current = await this.find(tx, profileId, sessionId, artifactId, true, true);
      await this.checkBase(tx, current, sessionId, baseVersion);
      if (current.type !== 'deck') {
        throw new GatewayError(
          400,
          `Only a deck has slides, and this Artifact is ${current.type}. Give it a new version with update_artifact.`,
        );
      }
      const latest = await this.stored(tx, current.id, current.version);
      const slides = changedSlides(slidesOf(latest.content), { op, ...change } as SlideChange);
      const revised = await this.versioned(
        tx,
        current,
        deckContent(slides),
        'agent',
        undefined,
        undefined,
        profileId,
      );
      await this.shown(tx, profileId, sessionId, revised.id);

      return { ...revised, slides: slides.length };
    });
  }

  /**
   * The agent's targeted edits to one: each `find` replaced in the latest version, whoever wrote
   * it, which becomes a new version checked as any other is (a component must still compile). A
   * deck's edits are in one slide, the rest kept as they are. The row is held, as for a slide,
   * so an edit never applies to a version another change is replacing at that moment.
   */
  async editSource(
    profileId: string,
    sessionId: string,
    input: unknown,
  ): Promise<SessionArtifact & { slides?: number }> {
    const { artifactId, baseVersion, edits, slide } = artifactSourceEditSchema.parse(input);

    return this.store.transaction(profileId, async (tx) => {
      const current = await this.find(tx, profileId, sessionId, artifactId, true, true);
      await this.checkBase(tx, current, sessionId, baseVersion);
      const latest = await this.stored(tx, current.id, current.version);
      let content: string;
      let slides: number | undefined;

      if (current.type === 'deck') {
        const all = slidesOf(latest.content);
        if (slide === undefined) {
          throw new GatewayError(
            400,
            `A deck is edited one slide at a time: say which \`slide\`, counting from 1. It has ${all.length}.`,
          );
        }
        const html = all[slide - 1];
        if (html === undefined) {
          throw new GatewayError(
            400,
            `The deck has ${all.length} ${all.length === 1 ? 'slide' : 'slides'}, so there is no slide ${slide}.`,
          );
        }
        const edited = editedSource(html, edits, `slide ${slide}`);
        if (edited.length > SESSION_ARTIFACT_MAX) throw tooLong(`Slide ${slide}`);
        const changed = changedSlides(all, { op: 'update', slide, html: edited });
        content = deckContent(changed);
        slides = changed.length;
      } else {
        if (slide !== undefined) {
          throw new GatewayError(
            400,
            `Only a deck has slides, and this Artifact is ${current.type}. Leave \`slide\` out.`,
          );
        }
        const edited = editedSource(latest.content, edits, 'the source');
        if (edited.length > SESSION_ARTIFACT_MAX) throw tooLong('The source');
        content = kept(current.type, { content: edited });
      }
      const revised = await this.versioned(
        tx,
        current,
        content,
        'agent',
        undefined,
        undefined,
        profileId,
      );
      await this.shown(tx, profileId, sessionId, revised.id);

      return slides === undefined ? revised : { ...revised, slides };
    });
  }

  /**
   * The owner's change by hand, saved as a version of theirs. `made` is the content after the
   * change, from the content of the version it is made from: the one the owner was looking at,
   * or, when the change carries the key of the stretch whose version is the latest, that version,
   * which then takes the new content in place. The key joins only the owner's own version, so an
   * agent's stays as written.
   * The panel that saved it already shows it, so nothing is told to bring it forward.
   */
  private byHand(
    profileId: string | null,
    sessionId: string,
    artifactId: string,
    asked: { version: number; editKey?: string | undefined },
    made: (type: SessionArtifactType, from: string) => string,
  ): Promise<SessionArtifact> {
    return this.store.transaction(profileId ?? artifactId, async (tx) => {
      const current = await this.find(tx, profileId, sessionId, artifactId, true, true);
      if (!EDITABLE_ARTIFACT_TYPES.includes(current.type)) {
        throw new GatewayError(
          409,
          'This kind of Artifact is not edited by hand. Ask the agent for a new version of it.',
        );
      }
      const latest = await this.stored(tx, current.id, current.version);
      const again =
        asked.editKey !== undefined &&
        latest.author === 'owner' &&
        latest.editKey === asked.editKey;
      // A stretch that goes on builds on its own version, which already holds its earlier changes.
      if (
        !again &&
        asked.version !== current.version &&
        (profileId === null ||
          current.sessionId !== sessionId ||
          (await this.collaborated(tx, current.id)))
      )
        throw new GatewayError(
          409,
          'This Artifact has changed. Reload the latest version before saving.',
        );
      const from = again ? latest : await this.stored(tx, current.id, asked.version);
      const content = made(current.type, from.content);

      const next = await (again
        ? this.replaced(tx, current, content)
        : this.versioned(tx, current, content, 'owner', undefined, asked.editKey));
      return profileId !== null && sessionId !== current.sessionId
        ? {
            ...next,
            attached: true,
            sessionId,
            visibility: 'private' as const,
            publicPath: null,
            passwordProtected: false,
          }
        : next;
    });
  }

  /**
   * What the owner saved after editing one by hand in the panel (`byHand`). A source is checked
   * as the agent's is and kept as it came; a deck gets that one slide.
   */
  edit(
    profileId: string | null,
    sessionId: string,
    artifactId: string,
    input: unknown,
  ): Promise<SessionArtifact> {
    const data = sessionArtifactEditSchema.parse(input);

    return this.byHand(profileId, sessionId, artifactId, data, (type, from) => {
      if (type !== 'deck') {
        if (data.slide !== undefined) throw new GatewayError(400, 'Only a deck has slides.');
        return kept(type, { content: data.content });
      }
      if (data.slide === undefined) {
        throw new GatewayError(400, 'Say which slide of the deck was edited.');
      }
      return deckContent(
        changedSlides(slidesOf(from), { op: 'update', slide: data.slide, html: data.content }),
      );
    });
  }

  /**
   * The owner's change to a deck's slides from the panel, made without the agent: one added,
   * copied, deleted or moved (`byHand`).
   */
  editSlides(
    profileId: string | null,
    sessionId: string,
    artifactId: string,
    input: unknown,
  ): Promise<SessionArtifact> {
    const data = deckSlidesEditSchema.parse(input);

    return this.byHand(profileId, sessionId, artifactId, data, (type, from) => {
      if (type !== 'deck') throw new GatewayError(400, 'Only a deck has slides.');
      return deckContent(ownerChangedSlides(slidesOf(from), data));
    });
  }

  /**
   * What the agent reads back before changing one: the source of a version, the latest unless
   * another is named, and who wrote it, since the owner may have edited it by hand since.
   */
  async read(profileId: string, sessionId: string, input: unknown) {
    const data = sessionArtifactReadSchema.parse(input);
    const artifact = await this.find(
      this.store.db,
      profileId,
      sessionId,
      data.artifactId,
      false,
      true,
    );
    const found = await this.stored(this.store.db, artifact.id, data.version ?? artifact.version);
    const about = {
      artifactId: artifact.id,
      title: artifact.title,
      type: artifact.type,
      version: found.version,
      latestVersion: artifact.version,
      writtenBy: found.author,
    };

    if (artifact.type !== 'deck') {
      if (data.slide !== undefined) {
        throw new GatewayError(
          400,
          `Only a deck has slides, and this Artifact is ${artifact.type}.`,
        );
      }
      return { ...about, content: found.content };
    }
    const slides = slidesOf(found.content).map((html, index) => ({ slide: index + 1, html }));
    if (data.slide === undefined) return { ...about, slides };
    const one = slides[data.slide - 1];
    if (!one) {
      throw new GatewayError(
        400,
        `The deck has ${slides.length} slides, so there is no slide ${data.slide}.`,
      );
    }

    return { ...about, slideCount: slides.length, ...one };
  }

  /** The conversation's Artifacts, the one changed last first. */
  async list(profileId: string, sessionId: string): Promise<SessionArtifact[]> {
    await this.sessions.session(profileId, sessionId);
    const rows = await this.store.db
      .select()
      .from(sessionArtifacts)
      .where(this.scope(profileId, sessionId, true))
      .orderBy(desc(sessionArtifacts.updatedAt));

    return rows.map((row) => ({
      ...recordOf(row),
      sessionId,
      ...(row.sessionId !== sessionId
        ? {
            attached: true,
            visibility: 'private' as const,
            publicPath: null,
            passwordProtected: false,
          }
        : {}),
    }));
  }

  /** Every Artifact of the profile, whatever conversation it was made in (listing.ts). */
  async listAll(
    profileId: string | null,
    input: unknown,
    id?: string,
    author?: string,
  ): Promise<{ items: ProfileArtifact[]; nextCursor: string | null }> {
    const query = profileArtifactsQuerySchema.parse(input);
    if (profileId) assertFound(await findProfile(this.store.db, profileId), 'Profile');
    const page = await pageProfileArtifacts(this.store.db, {
      profileId: author ?? profileId,
      id,
      ...query,
    });

    return {
      items: page.items.map((row) => ({
        ...recordOf(row.artifact),
        ...(profileId === null || id
          ? { authorId: row.artifact.profileId, authorName: row.artifact.authorName }
          : {}),
        sessionTitle: row.sessionTitle,
        sessionDeleted: row.sessionDeleted,
        projectId: row.projectId,
        pinned: row.artifact.pinned,
        folderId: row.artifact.folderId,
      })),
      nextCursor: page.nextCursor,
    };
  }

  /**
   * The owner's removal of one, for good: its versions go with it in the database, and its
   * public link answers nothing from then on.
   */
  async delete(profileId: string | null, sessionId: string, artifactId: string): Promise<void> {
    await this.store.transaction(profileId ?? artifactId, async (tx) => {
      const current = await this.find(tx, profileId, sessionId, artifactId, true);
      await tx.delete(sessionArtifacts).where(eq(sessionArtifacts.id, current.id));
    });
  }

  async version(
    profileId: string | null,
    sessionId: string,
    artifactId: string,
    version: number,
  ): Promise<SessionArtifactVersion> {
    const artifact = await this.find(this.store.db, profileId, sessionId, artifactId, false, true);
    const found = await this.stored(this.store.db, artifact.id, version);

    return {
      artifactId: artifact.id,
      version: found.version,
      author: found.author,
      ...(found.agentId ? { agentId: found.agentId } : {}),
      content: found.content,
      ...(artifact.type === 'react' ? { compiled: compiled(found.content) } : {}),
      ...(artifact.type === 'deck' ? { slides: slidesOf(found.content) } : {}),
      createdAt: found.createdAt.toISOString(),
    };
  }

  /**
   * A version as a file to keep. A deck is drawn by the gateway's browser (export.ts): a PDF or a
   * PowerPoint file of every slide, or one slide as a picture. A Document is a Word file, which
   * needs no browser, or a PDF, which does. A spreadsheet is an Excel file. It reads and changes
   * nothing. Whatever can be refused is refused before a browser is started.
   */
  async export(
    profileId: string | null,
    sessionId: string,
    artifactId: string,
    version: number,
    input: unknown,
  ): Promise<DeckExport> {
    const wanted = deckExportQuerySchema.parse(input);
    const artifact = await this.find(this.store.db, profileId, sessionId, artifactId, false, true);

    const { content } = await this.stored(this.store.db, artifact.id, version);
    return this.drawnFile(artifact, content, wanted);
  }

  /** What `export` draws from a version's content, however that version was found. */
  private async drawnFile(
    artifact: { type: SessionArtifactType; title: string },
    content: string,
    wanted: DeckExportQuery,
  ): Promise<DeckExport> {
    const refused = (what: string) =>
      new GatewayError(
        400,
        `${what} cannot be downloaded as ${wanted.format.toUpperCase()}. Pick a format its download menu offers.`,
      );

    if (artifact.type === 'sheet') {
      if (wanted.format === 'csv') {
        return {
          mimeType: 'text/csv; charset=utf-8',
          data: Buffer.from(sheetCsv(content)).toString('base64'),
        };
      }
      if (wanted.format !== 'xlsx') throw refused('A spreadsheet');
      return {
        mimeType: MIME.xlsx,
        data: (await sheetXlsx(artifact.title, content)).toString('base64'),
      };
    }
    if (artifact.type === 'markdown') {
      if (wanted.format === 'docx') {
        return {
          mimeType: MIME.docx,
          data: (await documentDocx(artifact.title, content)).toString('base64'),
        };
      }
      if (wanted.format !== 'pdf') throw refused('A document');
      this.assertDrawing('A document is drawn for a PDF');
      const pdf = await exportDocumentPdf(artifact.title, content);

      return { mimeType: pdf.mimeType, data: pdf.data.toString('base64') };
    }
    if (artifact.type !== 'deck') {
      throw new GatewayError(
        400,
        'Only a deck, a document and a spreadsheet are downloaded as files.',
      );
    }
    if (wanted.format === 'docx' || wanted.format === 'xlsx' || wanted.format === 'csv') {
      throw refused('A deck');
    }
    this.assertDrawing('A deck is drawn for a PDF, a picture or PowerPoint');
    const slides = slidesOf(content);
    let drawn: readonly string[] = slides;

    if (wanted.format === 'png') {
      const slide = wanted.slide === undefined ? undefined : slides[wanted.slide - 1];
      if (slide === undefined) {
        throw new GatewayError(
          400,
          wanted.slide === undefined
            ? 'A picture is of one slide: say which, counting from 1.'
            : `The deck has ${slides.length} ${slides.length === 1 ? 'slide' : 'slides'}, so there is no slide ${wanted.slide}.`,
        );
      }
      drawn = [slide];
    }
    const file = await exportDeck(artifact.title, drawn, {
      format: wanted.format,
      fonts: wanted.fonts,
    });

    return { mimeType: file.mimeType, data: file.data.toString('base64') };
  }

  /** The desktop app's own gateway has no browser to draw with. */
  private assertDrawing(what: string): void {
    if (this.local) {
      throw new GatewayError(
        409,
        `${what} only on a server gateway. This one runs inside the desktop app, which has no browser of its own to draw with.`,
      );
    }
  }

  /**
   * The owner's copy of one, in the same conversation and the same folder: private, unpinned,
   * and starting again at version 1 with the latest content, whoever wrote it.
   */
  async duplicate(
    profileId: string | null,
    sessionId: string,
    artifactId: string,
  ): Promise<SessionArtifact> {
    const now = new Date(this.clock());

    return this.store.transaction(profileId ?? artifactId, async (tx) => {
      const current = await this.find(tx, profileId, sessionId, artifactId);
      const latest = await this.stored(tx, current.id, current.version);
      const [row] = await tx
        .insert(sessionArtifacts)
        .values({
          id: randomUUID(),
          profileId: current.profileId,
          authorName: current.authorName,
          sessionId: current.sessionId,
          // A title is at most 120 characters, the copy's too.
          title: `${current.title.slice(0, 120 - COPY.length)}${COPY}`,
          type: current.type,
          // A copy of one whose conversation is gone stays beside it, under the same project.
          projectId: current.projectId,
          folderId: current.folderId,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      const made = assertFound(row, 'Artifact');
      await tx.insert(sessionArtifactVersions).values({
        artifactId: made.id,
        version: 1,
        content: latest.content,
        author: latest.author,
        agentId: latest.agentId,
        createdAt: now,
      });

      return recordOf(made);
    });
  }

  /** Where the owner keeps this profile's Artifacts on their page of them (folders.ts). */
  folders(profileId: string | null): Promise<ArtifactFolders> {
    return listFolders(this.store.db, profileId);
  }

  createFolder(profileId: string | null, input: unknown): Promise<ArtifactFolder> {
    return createFolder(this.store, this.clock, profileId, input);
  }

  renameFolder(
    profileId: string | null,
    folderId: string,
    input: unknown,
  ): Promise<ArtifactFolder> {
    return renameFolder(this.store, profileId, folderId, input);
  }

  deleteFolder(profileId: string | null, folderId: string): Promise<void> {
    return deleteFolder(this.store, profileId, folderId);
  }

  /**
   * What the owner changes of one with no new version: who reads it, the password its link asks
   * for, its name, its pin and its folder. None of them is a change to what it is, so it keeps its
   * place in the list.
   *
   * Public gives it a link made of a new secret; private takes the link away, and making it
   * public again gives another, so a link that was once shared never comes back to life. A new
   * password, or none, ends every pass a reader was given with the old one (password.ts).
   */
  async update(
    profileId: string | null,
    sessionId: string,
    artifactId: string,
    input: unknown,
  ): Promise<SessionArtifact> {
    const { visibility, password, title, pinned, folderId } =
      sessionArtifactUpdateSchema.parse(input);

    if (visibility === 'public' && this.local) {
      throw new GatewayError(
        409,
        'An Artifact can be made public only on a server gateway. This one runs inside the desktop app, where no link from outside reaches it.',
      );
    }
    // Hashed before the transaction, which a slow hash would otherwise hold open.
    const publicPassword =
      password === undefined ? undefined : password && (await hashPassword(password));

    return this.store.transaction(profileId ?? artifactId, async (tx) => {
      const current = await this.find(tx, profileId, sessionId, artifactId, true);
      // Only a folder of the same profile: another agent's is not found.
      if (folderId) await ownFolder(tx, profileId, folderId);
      const change = {
        ...(visibility !== undefined && visibility !== current.visibility
          ? {
              visibility,
              publicToken: visibility === 'public' ? randomBytes(32).toString('base64url') : null,
            }
          : {}),
        ...(publicPassword !== undefined ? { publicPassword } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(pinned !== undefined ? { pinned } : {}),
        ...(folderId !== undefined ? { folderId } : {}),
      };
      if (Object.keys(change).length === 0) return recordOf(current);
      const [row] = await tx
        .update(sessionArtifacts)
        .set(change)
        .where(eq(sessionArtifacts.id, current.id))
        .returning();

      return recordOf(assertFound(row, 'Artifact'));
    });
  }

  /**
   * The agent's change to who reads one, made as the owner's is: public is a new link each time,
   * private takes it away. Answers the link as the internet reaches it when the gateway knows
   * its own address, and null in its place when it does not, beside the path.
   */
  async share(
    profileId: string,
    sessionId: string,
    input: unknown,
  ): Promise<{ artifact: SessionArtifact; link: string | null }> {
    const { artifactId, visibility } = artifactShareSchema.parse(input);
    const artifact = await this.update(profileId, sessionId, artifactId, { visibility });
    const link =
      artifact.publicPath && this.publicUrl
        ? new URL(artifact.publicPath, this.publicUrl).toString()
        : null;

    return { artifact, link };
  }

  /**
   * A version as a file to send: its source as it was written, or a file `export` makes of it.
   * A format its type does not have (`ARTIFACT_FILE_FORMATS`) is refused with those it has,
   * before anything is read or drawn. It reads and changes nothing.
   */
  async file(
    profileId: string,
    sessionId: string,
    input: unknown,
  ): Promise<{ name: string; mimeType: MediaMime; data: Buffer; version: number }> {
    const wanted = artifactSendSchema.parse(input);
    const artifact = await this.find(this.store.db, profileId, sessionId, wanted.artifactId);
    const formats = artifactFileFormats(artifact.type);

    if (!formats.includes(wanted.format)) {
      throw new GatewayError(
        400,
        `This ${artifact.type} Artifact is sent as ${formats.join(' or ')}, not ${wanted.format}.`,
      );
    }
    if (wanted.slide !== undefined && wanted.format !== 'png') {
      throw new GatewayError(400, 'Only a picture of a deck is of one slide: leave `slide` out.');
    }
    const version = wanted.version ?? artifact.version;
    const name = `${fileTitle(artifact.title)}${wanted.slide ? ` - slide ${wanted.slide}` : ''}.${wanted.format}`;
    const { source } = ARTIFACT_FILE_FORMATS[artifact.type] as { source?: string };

    if (wanted.format === source) {
      const { content } = await this.stored(this.store.db, artifact.id, version);
      const type = mediaMimeOf(undefined, name);
      // A component's and a diagram's source have no type of their own: they are text.
      const mimeType = type === 'application/octet-stream' ? 'text/plain' : type;

      return { name, mimeType, data: Buffer.from(content, 'utf8'), version };
    }
    const made = await this.export(profileId, sessionId, artifact.id, version, {
      format: wanted.format as DeckExportQuery['format'],
      ...(wanted.slide === undefined ? {} : { slide: wanted.slide }),
    });

    return {
      name,
      mimeType: mediaMimeOf(made.mimeType, name),
      data: Buffer.from(made.data, 'base64'),
      version,
    };
  }

  /**
   * What a link answers: the latest version of the one Artifact that holds this secret while it
   * is public, and nothing of the conversation, the profile or any other version. One with a
   * password answers nothing of itself, its title included, until `pass` opens it (`unlock`).
   */
  async published(
    token: string,
    pass?: string,
  ): Promise<
    | { locked: true }
    | {
        locked: false;
        type: SessionArtifactType;
        title: string;
        /** What its page draws: a component compiled. */
        source: string;
        /** The source as written, for what its page offers to copy. */
        written: string;
        /** The pass that opened it, which its downloads carry; none for one without a password. */
        pass: string | undefined;
      }
  > {
    const found = await this.latestPublic(token);
    if (found.password && !passOpens(token, found.password, pass, this.clock())) {
      return { locked: true };
    }

    return {
      locked: false,
      type: found.type,
      title: found.title,
      source: drawn(found.type, found.content),
      written: found.content,
      pass: found.password ? pass : undefined,
    };
  }

  /**
   * A reader's try at a link's password: a pass to it when the password is right, `undefined`
   * when the link asks for none, and `false` when it is wrong.
   */
  async unlock(token: string, password: string): Promise<string | false | undefined> {
    const found = await this.latestPublic(token);
    if (!found.password) return undefined;

    return (await passwordMatches(password, found.password))
      ? issuePass(token, found.password, this.clock())
      : false;
  }

  /**
   * One file of what a link answers, for anyone holding it: the source as written, or a file
   * drawn from it as the owner's are (`drawnFile` above). Only a format its type offers
   * (PUBLIC_ARTIFACT_FORMATS); a drawing one waits for its turn at the browser (public-files.ts).
   * One with a password asks for a pass to it: the query's, which its page's Download menu
   * carries, or the cookie's (`cookie`).
   */
  async publicFile(
    token: string,
    input: unknown,
    cookie?: string,
  ): Promise<{ title: string; format: PublicArtifactFormat; mimeType: string; data: Buffer }> {
    const { format, pass } = publicArtifactExportQuerySchema.parse(input);
    const found = await this.latestPublic(token);
    const kept = found.password;
    if (kept && ![pass, cookie].some((given) => passOpens(token, kept, given, this.clock()))) {
      throw new GatewayError(401, 'This Artifact asks for its password.');
    }
    if (!PUBLIC_ARTIFACT_FORMATS[found.type].includes(format)) {
      throw new GatewayError(400, `This Artifact is not downloaded as ${format.toUpperCase()}.`);
    }
    const asWritten = SOURCE_FILES[format];
    if (asWritten) {
      return { title: found.title, format, mimeType: asWritten, data: Buffer.from(found.content) };
    }
    const file = await drawnInTurn(token, format, () =>
      this.drawnFile(found, found.content, { format: format as DeckExportQuery['format'] }),
    );

    return {
      title: found.title,
      format,
      mimeType: file.mimeType,
      data: Buffer.from(file.data, 'base64'),
    };
  }

  /**
   * The latest version of the one Artifact that holds this secret while it is public, as it is
   * kept. A desktop app's own gateway finds none, whatever its data holds.
   */
  private async latestPublic(token: string) {
    const [row] = this.local
      ? []
      : await this.store.db
          .select({
            type: sessionArtifacts.type,
            title: sessionArtifacts.title,
            password: sessionArtifacts.publicPassword,
            content: sessionArtifactVersions.content,
          })
          .from(sessionArtifacts)
          .innerJoin(
            sessionArtifactVersions,
            and(
              eq(sessionArtifactVersions.artifactId, sessionArtifacts.id),
              eq(sessionArtifactVersions.version, sessionArtifacts.version),
            ),
          )
          .where(
            and(eq(sessionArtifacts.publicToken, token), eq(sessionArtifacts.visibility, 'public')),
          )
          .limit(1);

    return assertFound(row, 'Artifact');
  }
}
