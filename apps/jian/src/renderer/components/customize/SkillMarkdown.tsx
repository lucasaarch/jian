import { Markdown } from '../chat/Markdown';

const frontmatter = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

export function SkillMarkdown({ text }: { text: string }) {
  return (
    <div className="min-w-0 break-words text-sm leading-relaxed">
      <Markdown text={text.replace(frontmatter, '').trimStart()} />
    </div>
  );
}
