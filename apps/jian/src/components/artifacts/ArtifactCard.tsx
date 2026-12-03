import { ArrowUpRight } from 'lucide-react';
import { useArtifact } from '../../hooks/useArtifacts';
import { type ArtifactWork, kindName } from '../../lib/artifacts';
import { ArtifactIcon } from './ArtifactIcon';

/** Something the agent made, or is making: what it is, and the way to it. */
export function ArtifactCard({
  gatewayUrl,
  work,
  working,
  onOpen,
}: {
  gatewayUrl: string;
  work: ArtifactWork;
  /** It is still being written. */
  working: boolean;
  onOpen: (artifactId: string) => void;
}) {
  // Its name is the artifact's own, which may have been changed since; until then, the agent's.
  const { data, error } = useArtifact(gatewayUrl, working ? null : work.id, null);
  const title = data?.artifact.title ?? work.title ?? 'Artifact';
  const kind = data?.artifact.kind ?? work.kind ?? '';
  const { id, version } = work;
  const about = working
    ? version === null && work.title
      ? 'Writing it…'
      : 'Changing it…'
    : error
      ? 'It is not there any more'
      : version && version > 1
        ? `${kindName(kind)}, version ${version}`
        : kindName(kind);

  return (
    <button
      type="button"
      disabled={working || !id || error !== null}
      onClick={() => {
        if (id) onOpen(id);
      }}
      className="group flex w-full min-w-0 items-center gap-3 rounded-3xl border border-glass-edge bg-surface p-3 text-left transition-colors enabled:hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-accent"
    >
      <span
        className={`grid size-10 shrink-0 place-items-center rounded-2xl bg-glass-press ${working ? 'animate-pulse motion-reduce:animate-none' : ''}`}
      >
        <ArtifactIcon kind={kind} />
      </span>
      <span className="grid min-w-0 flex-1 grid-cols-1">
        <span className="truncate text-sm">{title}</span>
        <span className="truncate text-xs text-muted">{about}</span>
      </span>
      {working || error ? null : (
        <ArrowUpRight
          size={15}
          aria-hidden="true"
          className="mr-1.5 shrink-0 text-muted transition-colors group-hover:text-ink"
        />
      )}
    </button>
  );
}
