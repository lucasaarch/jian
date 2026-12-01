import { Check, Copy, Square, SquareCheck } from 'lucide-react';
import { lexer, type MarkedToken, type Token, type Tokens } from 'marked';
import {
  createContext,
  type MouseEvent,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { toast } from 'sonner';
import { languageNamed } from '../../lib/highlight';
import { openLink, webAddress } from '../../platform/openExternalUrl';

import { CodeViewer } from '../code/CodeViewer';

const entity = /&(?:#\d+|#x[\da-f]+|[a-z][\da-z]*);/gi;

/** The characters `&amp;` and the like stand for. One of them at a time, so nothing else is read. */
const decoded = (text: string) =>
  text.replace(
    entity,
    (code) => new DOMParser().parseFromString(code, 'text/html').body.textContent ?? code,
  );

/** Whether it is being written: each word comes in as it is. */
const Writing = createContext(false);

function Words({ text }: { text: string }) {
  if (!useContext(Writing)) return text;
  // Every other one is the space between two of them.
  return text.split(/(\s+)/).map((word, at) =>
    at % 2 === 1 || !word ? (
      word
    ) : (
      <span key={key(at)} className="word-in">
        {word}
      </span>
    ),
  );
}

function Link({ href, children }: { href: string; children: ReactNode }) {
  const address = webAddress(href);
  // An address of another kind is not followed: a model does not choose what the app opens.
  if (!address) return children;
  const open = (event: MouseEvent) => {
    event.preventDefault();
    openLink(address).catch(() => toast.error('The link could not be opened.'));
  };
  return (
    <a
      href={address}
      title={address}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open}
      className="underline decoration-ink/30 underline-offset-3 transition-colors hover:decoration-ink"
    >
      {children}
    </a>
  );
}

function CodeBlock({ text, lang }: { text: string; lang: string | undefined }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => toast.error('The code could not be copied.'),
    );

  return (
    <div className="grid min-w-0 grid-cols-1 rounded-2xl border border-glass-edge bg-surface">
      <div className="flex items-center justify-between gap-2 pt-1.5 pr-1.5 pl-4 text-xs text-muted select-none">
        <span className="min-w-0 truncate">{lang?.split(/\s/)[0] || 'Code'}</span>
        <button
          type="button"
          aria-label={copied ? 'Copied' : 'Copy code'}
          onClick={copy}
          className="grid size-7 place-items-center rounded-full transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </button>
      </div>
      <CodeViewer
        text={text}
        language={languageNamed(lang)}
        numbers={false}
        className="pt-1 pb-3.5"
      />
    </div>
  );
}

function Table({ header, rows, align }: Tokens.Table) {
  const style = (column: number) => ({ textAlign: align[column] ?? 'left' }) as const;
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: what scrolls is reached by the keyboard.
    <div tabIndex={0} className="overflow-x-auto">
      <table className="border-collapse text-sm leading-relaxed [overflow-wrap:normal]">
        <thead>
          <tr className="border-b border-line">
            {header.map((cell, at) => (
              <th key={key(at)} style={style(at)} className="py-1.5 pr-6 font-semibold">
                {inline(cell.tokens)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, at) => (
            <tr key={key(at)} className="border-b border-glass-edge last:border-0">
              {row.map((cell, column) => (
                <td key={key(column)} style={style(column)} className="py-1.5 pr-6 align-top">
                  {inline(cell.tokens)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What is written only grows at its end, so a place in it is what stands there. */
const key = (at: number) => `${at}`;

function piece(token: MarkedToken): ReactNode {
  switch (token.type) {
    case 'strong':
      return <strong className="font-semibold">{inline(token.tokens)}</strong>;
    case 'em':
      return <em>{inline(token.tokens)}</em>;
    case 'del':
      return <del>{inline(token.tokens)}</del>;
    case 'codespan':
      return (
        <code className="rounded-md bg-glass-press px-1 py-0.5 text-[0.88em]">{token.text}</code>
      );
    case 'br':
      return <br />;
    case 'link':
      return <Link href={token.href}>{inline(token.tokens)}</Link>;
    // Not loaded: its address would tell whoever wrote it that it was seen, and what it carries.
    case 'image':
      return <Link href={token.href}>{token.text || token.href}</Link>;
    case 'checkbox':
      return token.checked ? (
        <SquareCheck size={15} aria-label="Done" className="mr-1.5 inline align-[-2px]" />
      ) : (
        <Square size={15} aria-label="To do" className="mr-1.5 inline align-[-2px]" />
      );
    case 'escape':
      return token.text;
    case 'text':
      return token.tokens ? inline(token.tokens) : <Words text={decoded(token.text)} />;
    // HTML, among others, is shown as it was written and never made.
    default:
      return token.raw;
  }
}

function inline(tokens: Token[]): ReactNode {
  return tokens.map((token, at) => <Piece key={key(at)} token={token} />);
}

const Piece = ({ token }: { token: Token }) => piece(token as MarkedToken);

/** A message's own headings start under those of the page. */
const headings = ['h3', 'h4', 'h5', 'h6', 'h6', 'h6'] as const;

function block(token: MarkedToken): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const Heading = headings[token.depth - 1] ?? 'h6';
      return (
        <Heading
          className={`mt-2 font-semibold first:mt-0 ${token.depth === 1 ? 'text-xl' : token.depth === 2 ? 'text-lg' : ''}`}
        >
          {inline(token.tokens)}
        </Heading>
      );
    }
    case 'code':
      return <CodeBlock text={token.text} lang={token.lang} />;
    case 'table':
      return <Table {...token} />;
    case 'hr':
      return <hr className="border-line" />;
    case 'blockquote':
      return (
        <blockquote className="grid grid-cols-1 gap-3 border-l-2 border-line pl-4 text-muted">
          {blocks(token.tokens)}
        </blockquote>
      );
    case 'list': {
      const items = token.items.map((item, at) => (
        <li
          key={key(at)}
          className={`pl-1 ${item.task ? '-ml-5 list-none' : ''} ${token.loose ? '[&:not(:first-child)]:mt-3' : ''}`}
        >
          <div className="grid grid-cols-1 gap-1.5">{listItem(item.tokens)}</div>
        </li>
      ));
      return token.ordered ? (
        <ol start={token.start || 1} className="list-decimal space-y-1 pl-6 marker:text-muted">
          {items}
        </ol>
      ) : (
        <ul className="list-disc space-y-1 pl-5 marker:text-muted">{items}</ul>
      );
    }
    case 'paragraph':
      return <p>{inline(token.tokens)}</p>;
    default:
      return <p className="whitespace-pre-wrap">{piece(token)}</p>;
  }
}

/** An item's box and its words are one line; what comes under them is blocks of its own. */
function listItem(tokens: Token[]): ReactNode {
  const first = tokens.findIndex(({ type }) => type !== 'checkbox' && type !== 'text');
  const line = first < 0 ? tokens : tokens.slice(0, first);
  return (
    <>
      {line.length > 0 ? <div>{inline(line)}</div> : null}
      {first < 0 ? null : blocks(tokens.slice(first))}
    </>
  );
}

const blocks = (tokens: Token[]): ReactNode =>
  tokens.map((token, at) => <Block key={key(at)} token={token} />);

/** A block that is as it was is not made again: while an answer is written, only its end changes. */
const Block = memo(
  ({ token }: { token: Token }) => block(token as MarkedToken),
  (before, after) => before.token.raw === after.token.raw && before.token.type === after.token.type,
);

/** What an agent wrote, in Markdown. Nothing in it becomes HTML but what is made here. */
export function Markdown({
  text,
  writing = false,
  wrapped = false,
}: {
  text: string;
  writing?: boolean;
  /** Its lines end where a file's are wrapped, and not where who wrote it wanted them to. */
  wrapped?: boolean;
}) {
  const tokens = useMemo(() => lexer(text, { gfm: true, breaks: !wrapped }), [text, wrapped]);
  return (
    <div className="grid max-w-full min-w-0 grid-cols-1 gap-3 text-[15px] leading-relaxed [overflow-wrap:anywhere]">
      <Writing value={writing}>{blocks(tokens)}</Writing>
    </div>
  );
}
