import { Markdown } from '../chat/Markdown';

const frontmatter = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

export function SkillMarkdown({ text, headingStart = 2 }: { text: string; headingStart?: 2 | 3 }) {
  return (
    <div className="min-w-0 break-words text-sm leading-relaxed">
      <Markdown text={text.replace(frontmatter, '').trimStart()} headingStart={headingStart} />
    </div>
  );
}
