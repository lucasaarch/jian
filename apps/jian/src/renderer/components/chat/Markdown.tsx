import { lexer, type MarkedToken, type Token, type Tokens, walkTokens } from 'marked';
import { createContext, memo, type ReactNode, useContext, useMemo } from 'react';
import { mac } from '../../lib/window/platform';
import { MarkdownCodeBlock } from './MarkdownCodeBlock';
import { RevealedText } from './RevealedText';

const Writing = createContext(false);
const OpenLink = createContext<((url: string) => Promise<void> | void) | undefined>(undefined);
const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
const HeadingLevels = createContext<ReadonlyMap<Token, number> | null>(null);
const entities = /&(?:#\d{1,10}|#x[\da-f]{1,8}|[a-z][\da-z]{1,30});/gi;

function decoded(text: string) {
  return text.replace(
    entities,
    (entity) => new DOMParser().parseFromString(entity, 'text/html').body.textContent ?? entity,
  );
}

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  writing = false,
  headingStart,
  onOpenLink,
}: {
  text: string;
  streaming?: boolean;
  writing?: boolean;
  headingStart?: 2 | 3;
  onOpenLink?: (url: string) => Promise<void> | void;
}) {
  const tokens = useMemo(
    () => lexer(streaming ? completeInlineMarkers(text) : text, { gfm: true, breaks: true }),
    [streaming, text],
  );
  const levels = useMemo(() => {
    if (!headingStart) return null;
    const result = new Map<Token, number>();
    let firstDepth: number | undefined;
    let previous = headingStart - 1;
    walkTokens(tokens, (token) => {
      if (token.type !== 'heading') return;
      const { depth } = token as Tokens.Heading;
      firstDepth ??= depth;
      previous = Math.min(
        6,
        previous + 1,
        Math.max(headingStart, headingStart + depth - firstDepth),
      );
      result.set(token, previous);
    });
    return result;
  }, [headingStart, tokens]);
  return (
    <Writing.Provider value={writing}>
      <OpenLink.Provider value={onOpenLink}>
        <HeadingLevels.Provider value={levels}>
          <div className="grid min-w-0 grid-cols-1 gap-3">{blocks(tokens)}</div>
        </HeadingLevels.Provider>
      </OpenLink.Provider>
    </Writing.Provider>
  );
});

// Code fences are already lexed as code while open. A partial inline marker should look
// formatted as its closing marker arrives, with the stored text kept exactly as received.
function completeInlineMarkers(text: string): string {
  const fences = text.match(/^ {0,3}(?:```|~~~)/gm);
  if ((fences?.length ?? 0) % 2) return text;
  const start = text.lastIndexOf('\n') + 1;
  const line = text
    .slice(start)
    .replace(/(\*{1,2}|_{1,2}|`)$/, (marks, _, at, whole) =>
      whole.slice(0, at).split(marks).length % 2 === 0 ? marks : '',
    );
  const trimmed = line.trimEnd();
  for (const mark of ['`', '**', '__']) {
    if (trimmed.split(mark).length % 2 === 0) return text.slice(0, start) + trimmed + mark;
  }
  return text.slice(0, start) + line;
}

function Words({ text }: { text: string }) {
  return <RevealedText text={text} writing={useContext(Writing)} />;
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  const openLink = useContext(OpenLink);
  const url = href.length <= 4096 ? URL.parse(decoded(href)) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    return children;
  return (
    <a
      href={url.href}
      title={url.href}
      target="_blank"
      rel="noopener noreferrer"
      className="underline decoration-ink/30 underline-offset-3 hover:decoration-ink"
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.altKey || event.shiftKey) return;

        const openInSystemBrowser = event.metaKey || (event.ctrlKey && !mac);
        if (openInSystemBrowser) {
          if (!window.jian) return;
          event.preventDefault();
          void Promise.resolve(window.jian.openLink(url.href)).catch(() => {});
          return;
        }

        if (!openLink && !window.jian) return;
        event.preventDefault();
        if (openLink) {
          void Promise.resolve(openLink(url.href)).catch(() => {});
          return;
        }
        void Promise.resolve(window.jian.openLink(url.href)).catch(() => {});
      }}
    >
      {children}
    </a>
  );
}

function TokenView({ token }: { token: MarkedToken }) {
  const levels = useContext(HeadingLevels);
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const level = levels?.get(token) ?? Math.min(6, token.depth + 2);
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
      return <ExternalLink href={token.href}>{blocks(token.tokens)}</ExternalLink>;
    case 'image':
      // A message cannot make the app fetch an address merely by being opened.
      return <ExternalLink href={token.href}>{token.text || token.href}</ExternalLink>;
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
      return token.tokens ? blocks(token.tokens) : <Words text={decoded(token.text)} />;
    case 'paragraph':
      return <p>{blocks(token.tokens)}</p>;
    case 'code':
      return <MarkdownCodeBlock text={token.text} language={token.lang} />;
    case 'table':
      return <Table token={token} />;
    case 'blockquote':
      return (
        <blockquote className="grid min-w-0 grid-cols-1 gap-2 border-l-2 border-line pl-3 text-muted">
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
    // biome-ignore lint/suspicious/noArrayIndexKey: Stable positions keep revealed words mounted across chunks.
    <TokenView key={position} token={token as MarkedToken} />
  ));
}

function Table({ token }: { token: Tokens.Table }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: A horizontally scrollable table needs a keyboard scroll target.
    <section aria-label="Table" tabIndex={0} className="min-w-0 overflow-x-auto">
      <table className="min-w-max border-collapse text-[14px]/5">
        <thead>
          <tr className="border-b border-line">
            {token.header.map((cell, column) => (
              <th
                // biome-ignore lint/suspicious/noArrayIndexKey: Markdown table columns are positional.
                key={column}
                scope="col"
                style={{ textAlign: cell.align ?? 'left' }}
                className="py-1.5 pr-5 font-semibold"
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
                  className="py-1.5 pr-5 align-top"
                >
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
