import type { ArtifactView } from '@jian/protocol';
import type { ToolUse } from './thread';

export type ArtifactKind = 'html' | 'react' | 'markdown' | 'mermaid' | 'deck' | 'sheet' | 'diagram';

/** What each kind is called. */
const kinds: Record<ArtifactKind, string> = {
  html: 'Page',
  react: 'Component',
  markdown: 'Document',
  mermaid: 'Diagram',
  deck: 'Slides',
  sheet: 'Sheet',
  diagram: 'Drawing',
};

const isKind = (kind: string): kind is ArtifactKind => kind in kinds;

/** The kind of an artifact; one this panel cannot draw is none. */
export const kindOf = ({ kind }: Pick<ArtifactView, 'kind'>) => (isKind(kind) ? kind : null);
export const kindName = (kind: string) => (isKind(kind) ? kinds[kind] : 'Artifact');

/** An artifact an agent makes or changes in a conversation. */
export interface ArtifactWork {
  /** Not known while it is being made. */
  id: string | null;
  /** As the agent called it, where it makes it. */
  title: string | null;
  kind: string | null;
  version: number | null;
}

/** What a tool call does to an artifact, or nothing when it is no such call or it failed. */
export function artifactOf({ name, input, outcome, result }: ToolUse): ArtifactWork | null {
  if (name !== 'create_artifact' && name !== 'update_artifact') return null;
  if (outcome === 'failed' || outcome === 'dropped') return null;
  let given: Record<string, unknown> = {};
  try {
    given = Object(JSON.parse(input));
  } catch {
    // Cut or not there: it is told by what came back.
  }
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
  const version = /version (\d+)\)?\s*$/.exec(result ?? '')?.[1];
  const id = /artifact `([^`]+)`/.exec(result ?? '')?.[1] ?? text(given.id);
  // Over, and it does not say of which: there is nothing to open.
  if (outcome === 'done' && (!id || !version)) return null;
  return {
    id: id ?? null,
    title: text(given.title),
    kind: text(given.kind),
    version: version ? Number(version) : null,
  };
}
