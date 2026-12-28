import { decodeHTMLStrict } from 'entities';
import { lexer, type MarkedToken, type Token, type Tokens } from 'marked';
import { memo, type ReactNode, useContext, useMemo, useState } from 'react';
import { MarkdownImages, MarkdownLinks } from '../../ui/markdown';
import { MarkdownCodeBlock } from './answer-code-block';

export type BubbleEntry = 'new' | 'existing' | 'opening';

const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
export const AnswerMarkdown = memo(function AnswerMarkdown({
  text,
  entry = 'existing',
  actions,
}: {
  text: string;
  entry?: BubbleEntry;
  actions?: (text: string, offset: number) => ReactNode;
}) {
  const tokens = useMemo(() => lexer(text, { gfm: true, breaks: true }), [text]);
  const parts = bubbles(tokens);
  // Keep the initial history still. Later paragraphs can join this same answer as new bubbles.
  const [skip, setSkip] = useState(() => (entry === 'new' ? 0 : parts.length));
  // The first read can append to the cached answer before the conversation opens.
  if (entry === 'opening' && skip !== parts.length) setSkip(parts.length);
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1.5">
      {parts.map(({ start, content }, index) => {
        const code =
          content.filter((token) => token.type !== 'space').length === 1 &&
          content[0].type === 'code';
        const table = content.some((token) => token.type === 'table');
        const wide = !table && content.some((token) => token.type === 'code');
        const raw = content
          .map((token) => token.raw)
          .join('')
          .trim();
        return (
          <div className="bubble-row" key={start} data-enter={index >= skip || undefined}>
            <div
              className={code ? 'min-w-0 w-full' : table ? 'answer-bubble w-full' : 'answer-bubble'}
              data-wide={wide || undefined}
            >
              {blocks(content)}
            </div>
            {actions?.(raw, start)}
          </div>
        );
      })}
    </div>
  );
});

// Follow the channel's paragraph breaks, but split only after parsing. Blank lines inside
// list items, quotes and fenced code belong to those blocks. Keep the tail in the last bubble.
function bubbles(tokens: Token[]) {
  const parts: { start: number; content: Token[] }[] = [];
  let offset = 0;
  let pause = false;
  for (const token of tokens) {
    const start = offset;
    offset += token.raw.length;
    if (token.type === 'def') continue;
    if (token.type === 'space') {
      parts.at(-1)?.content.push(token);
      pause = token.raw.includes('\n\n');
      continue;
    }
    const current = parts.at(-1);
    const previous = current?.content.findLast((item) => item.type !== 'space');
    const split =
      pause &&
      parts.length < 8 &&
      previous?.type !== 'heading' &&
      previous?.type !== 'hr' &&
      token.type !== 'hr';
    if (!current || split) parts.push({ start, content: [token] });
    else current.content.push(token);
    pause = token.raw.endsWith('\n\n');
  }
  return parts;
}

function ExternalLink({
  href,
  label,
  children,
}: {
  href: string;
  label: string;
  children: ReactNode;
}) {
  const customLink = useContext(MarkdownLinks);
  const url = href.length <= 4096 ? URL.parse(decodeHTMLStrict(href)) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return children;
  }

  return (
    customLink?.(url.href, label) ?? (
      <a
        href={url.href}
        title={url.href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-link underline decoration-ink/30 underline-offset-3 hover:decoration-ink"
      >
        {children}
      </a>
    )
  );
}

function AnswerImage({ token }: { token: Tokens.Image }) {
  const image = useContext(MarkdownImages)?.(token.href, token.text);
  const label = token.text || token.href;
  return (
    image ?? (
      <ExternalLink href={token.href} label={label}>
        {label}
      </ExternalLink>
    )
  );
}

function TokenView({ token }: { token: MarkedToken }) {
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const level = Math.min(6, token.depth + 2);
      const Heading = headings[level - 1] ?? 'h6';
      return (
        <Heading
          className={`font-semibold ${token.depth === 1 ? 'text-xl' : token.depth === 2 ? 'text-lg' : ''}`}
        >
          {blocks(token.tokens)}
        </Heading>
      );
    }
    case 'strong':
      return <strong className="font-semibold">{blocks(token.tokens)}</strong>;
    case 'em':
      return <em>{blocks(token.tokens)}</em>;
    case 'del':
      return <del>{blocks(token.tokens)}</del>;
    case 'codespan':
      return <code className="rounded bg-glass-press px-1 py-0.5 text-[0.88em]">{token.text}</code>;
    case 'br':
      return <br />;
    case 'link':
      return (
        <ExternalLink href={token.href} label={decodeHTMLStrict(token.text)}>
          {blocks(token.tokens)}
        </ExternalLink>
      );
    case 'image':
      // A message cannot make the app fetch an address merely by being opened.
      return <AnswerImage token={token} />;
    case 'checkbox':
      return (
        <input
          type="checkbox"
          checked={token.checked}
          disabled
          aria-label={token.checked ? 'Done' : 'To do'}
          className="mr-1.5 accent-current"
        />
      );
    case 'escape':
      return token.text;
    case 'text':
      return token.tokens ? blocks(token.tokens) : decodeHTMLStrict(token.text);
    case 'paragraph':
      return <p>{blocks(token.tokens)}</p>;
    case 'code':
      return <MarkdownCodeBlock text={token.text} language={token.lang} />;
    case 'table':
      return <Table token={token} />;
    case 'blockquote':
      return (
        <blockquote className="grid min-w-0 grid-cols-1 gap-2 border-l-2 border-line pl-3">
          {blocks(token.tokens)}
        </blockquote>
      );
    case 'hr':
      return <hr className="border-line" />;
    case 'list': {
      const items = token.items.map((item, position) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: The prefix of a streamed list keeps its position.
        <li key={position} className={item.task ? 'list-none' : undefined}>
          {blocks(item.tokens)}
        </li>
      ));
      return token.ordered ? (
        <ol start={token.start || 1} className="list-decimal space-y-1 pl-6">
          {items}
        </ol>
      ) : (
        <ul className="list-disc space-y-1 pl-5">{items}</ul>
      );
    }
    default:
      // Raw HTML is rendered as text. React escapes it before it reaches the DOM.
      return token.raw;
  }
}

function blocks(tokens: Token[]): ReactNode {
  return tokens.map((token, position) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: Stable positions keep Markdown blocks mounted across chunks.
    <TokenView key={position} token={token as MarkedToken} />
  ));
}

function Table({ token }: { token: Tokens.Table }) {
  return (
    <section aria-label="Table" className="min-w-0 @container/table">
      <table className="answer-table w-full border-collapse text-[14px]/5 [overflow-wrap:anywhere]">
        <thead>
          <tr className="border-b border-line">
            {token.header.map((cell, column) => (
              <th
                // biome-ignore lint/suspicious/noArrayIndexKey: Markdown table columns are positional.
                key={column}
                scope="col"
                style={{ textAlign: cell.align ?? 'left' }}
                className="py-1.5 pr-4 font-semibold last:pr-0"
              >
                {blocks(cell.tokens)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {token.rows.map((row, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Markdown table rows are positional.
            <tr key={index} className="border-b border-line last:border-0">
              {row.map((cell, column) => (
                <td
                  // biome-ignore lint/suspicious/noArrayIndexKey: Markdown table columns are positional.
                  key={column}
                  style={{ textAlign: cell.align ?? 'left' }}
                  className="py-1.5 pr-4 align-top last:pr-0"
                >
                  <span className="cell-heading text-xs font-semibold text-muted">
                    {blocks(token.header[column]?.tokens ?? [])}
                  </span>
                  {blocks(cell.tokens)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
