import type { SkillView } from '@jian/protocol';
import { Pencil } from 'lucide-react';
import { useId } from 'react';
import { fromGithub } from '../../lib/skills';
import { Button } from '../Button';
import { Markdown } from '../chat/Markdown';
import { Dialog } from '../Dialog';

const originOf = ({ origin }: SkillView) => {
  const source = fromGithub(origin);
  if (source) return `From ${source.repo} on GitHub`;
  return origin.kind === 'builtin' ? 'Comes with Jian' : 'Written in Jian';
};

/** A skill as an agent reads it: when it is called for, and then what it says. */
export function SkillReader({
  open,
  skill,
  trouble,
  onEdit,
  onOpenChange,
}: {
  open: boolean;
  /** Undefined until it was read. */
  skill: SkillView | undefined;
  /** Why it could not be read. */
  trouble?: string;
  /** Leads to changing it, where that is done. */
  onEdit?: () => void;
  onOpenChange: (open: boolean) => void;
}) {
  const when = useId();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={skill?.name ?? 'Skill'} size="page">
      {/* Stays as what it says goes by under it. Its right is the close button's. */}
      <header className="sticky top-0 z-1 flex min-h-20 items-center justify-between gap-4 border-b border-glass-edge bg-surface py-4 pr-20 pl-7">
        <div className="grid min-w-0 grid-cols-1">
          <h2 className="truncate text-lg font-semibold tracking-tight">
            {skill?.name ?? 'Skill'}
          </h2>
          {skill ? <p className="truncate text-[13px] text-muted">{originOf(skill)}</p> : null}
        </div>
        {skill && skill.origin.kind !== 'builtin' && onEdit ? (
          <Button type="button" size="sm" onClick={onEdit}>
            <Pencil size={14} aria-hidden="true" /> Edit
          </Button>
        ) : null}
      </header>
      {skill ? (
        <div className="grid grid-cols-1 gap-7 p-7 pb-0">
          <section
            aria-labelledby={when}
            className="grid grid-cols-1 gap-1 rounded-2xl bg-glass-hover px-5 py-4"
          >
            <h3 id={when} className="text-xs font-medium text-muted">
              When to use it
            </h3>
            <p className="text-sm leading-relaxed wrap-anywhere">{skill.description}</p>
          </section>
          <Markdown text={skill.instructions} wrapped />
        </div>
      ) : (
        <p role="status" className={`p-7 pb-0 text-sm ${trouble ? 'text-bad' : 'text-muted'}`}>
          {trouble ?? 'Reading it…'}
        </p>
      )}
    </Dialog>
  );
}
