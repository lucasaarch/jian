import type { PluginSkillDetail, SkillView } from '@jian/protocol';
import { BookOpen, ChevronRight, Pencil } from 'lucide-react';
import { fromGit } from '../../lib/skills';
import { Button } from '../Button';
import { MarkdownReader } from '../MarkdownReader';
import { Page } from '../Page';
import { ToolbarItem } from '../shell/slots';
import { Trouble } from './parts';

export type OfficialPluginSkillDetail = {
  plugin: string;
  name: string;
  description: string;
  instructions: string;
};

type SkillDetail = SkillView | PluginSkillDetail | OfficialPluginSkillDetail;

const originOf = (skill: SkillDetail) => {
  if ('plugin' in skill) return `From ${skill.plugin}`;
  if (skill.createdBy) return `By ${skill.createdBy}`;
  const { origin } = skill;
  const source = fromGit(origin);
  if (source) return `From ${source.url}`;
  return origin.kind === 'builtin' ? 'By Jian' : 'Written in Jian';
};

export function SkillMark({ large = false }: { large?: boolean }) {
  return (
    <span
      className={`grid shrink-0 place-items-center border border-glass-edge bg-ink/5 ${large ? 'size-12 rounded-2xl' : 'size-8 rounded-lg'}`}
    >
      <BookOpen size={large ? 28 : 18} strokeWidth={1.75} aria-hidden="true" />
    </span>
  );
}

/** The complete instructions as an agent reads them, with the skill's source in the header. */
export function SkillDetailPage({
  name,
  skill,
  trouble,
  onRetry,
  onEdit,
  onBack,
}: {
  name: string;
  skill?: SkillDetail;
  trouble?: string;
  onRetry: () => void;
  onEdit?: () => void;
  onBack: () => void;
}) {
  return (
    <>
      <ToolbarItem placement="start">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-[13px]">
          <button
            type="button"
            onClick={onBack}
            className="truncate text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            Skills
          </button>
          <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-muted" />
          <span aria-current="page" className="truncate text-ink">
            {name}
          </span>
        </nav>
      </ToolbarItem>
      <Page
        title={name}
        leading={<SkillMark large />}
        byline={skill ? originOf(skill) : undefined}
        intro={
          skill?.description ? <span className="block pt-2">{skill.description}</span> : undefined
        }
        titleActions={
          skill && 'origin' in skill && skill.origin.kind !== 'builtin' && onEdit ? (
            <Button type="button" onClick={onEdit}>
              <Pencil size={14} aria-hidden="true" /> Edit
            </Button>
          ) : null
        }
      >
        {trouble ? <Trouble error={trouble} onRetry={onRetry} /> : null}
        {skill ? (
          <MarkdownReader text={skill.instructions} label="Skill" />
        ) : !trouble ? (
          <div role="status" aria-label="Loading skill" className="grid gap-3">
            <div aria-hidden="true" className="grid gap-3 motion-safe:animate-pulse">
              <div className="h-4 w-1/3 rounded bg-glass-press" />
              <div className="h-3 w-5/6 rounded bg-glass-press" />
              <div className="h-3 w-2/3 rounded bg-glass-press" />
            </div>
          </div>
        ) : null}
      </Page>
    </>
  );
}
