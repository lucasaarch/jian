import type { ArtifactView } from '@jian/protocol';
import { Pin } from 'lucide-react';
import { motion } from 'motion/react';
import { useRef } from 'react';
import { kindName } from '../../lib/artifacts';
import { when } from '../../lib/format';
import { ArtifactMenu } from './ArtifactMenu';
import { ArtifactPreview } from './ArtifactPreview';

/** The folder under a point of the window, where there is one. */
export const folderAt = (x: number, y: number) =>
  document
    .elementsFromPoint(x, y)
    .map((element) => element.closest<HTMLElement>('[data-folder]')?.dataset.folder)
    .find((id) => id !== undefined) ?? null;

/** An artifact among the others: what it looks like, what it is called, and into a folder if it is dragged there. */
export function ArtifactTile({
  gatewayUrl,
  artifact,
  onOpen,
  onOver,
  onDrop,
}: {
  gatewayUrl: string;
  artifact: ArtifactView;
  onOpen: (artifactId: string) => void;
  /** It is held over a folder, or over none. */
  onOver: (folderId: string | null) => void;
  onDrop: (folderId: string) => void;
}) {
  const { id, kind, title, pinned, updatedAt } = artifact;
  // Let go of, it was dragged and not pressed.
  const dragged = useRef(false);

  return (
    <motion.li
      drag
      dragSnapToOrigin
      dragMomentum={false}
      whileDrag={{ scale: 0.94, zIndex: 40, opacity: 0.9, pointerEvents: 'none' }}
      transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
      onDragStart={() => {
        dragged.current = true;
      }}
      onDrag={(event) => {
        if ('clientX' in event) onOver(folderAt(event.clientX, event.clientY));
      }}
      onDragEnd={(event) => {
        onOver(null);
        const folder = 'clientX' in event ? folderAt(event.clientX, event.clientY) : null;
        if (folder) onDrop(folder);
        window.setTimeout(() => {
          dragged.current = false;
        }, 0);
      }}
      className="relative min-w-0 overflow-hidden rounded-3xl border border-glass-edge bg-surface transition-colors hover:bg-hover"
    >
      <button
        type="button"
        aria-label={title}
        aria-describedby={`${id}-about`}
        onClick={() => {
          if (!dragged.current) onOpen(id);
        }}
        className="absolute inset-0 z-10 rounded-3xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      />
      <ArtifactPreview gatewayUrl={gatewayUrl} artifact={artifact} />
      <div className="flex min-w-0 items-center gap-2 py-3 pr-2 pl-4">
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
          <p className="flex min-w-0 items-center gap-1.5 text-sm">
            <span className="truncate">{title}</span>
            {pinned ? (
              <Pin size={12} aria-label="Pinned" className="shrink-0 fill-current text-muted" />
            ) : null}
          </p>
          <p id={`${id}-about`} className="truncate text-xs text-muted">
            {kindName(kind)}, {when(updatedAt)}
          </p>
        </div>
        <div className="relative z-20">
          <ArtifactMenu gatewayUrl={gatewayUrl} artifact={artifact} onOpen={onOpen} />
        </div>
      </div>
    </motion.li>
  );
}
