import { ArrowDown, ArrowUp, CaseSensitive, ListTree, Search } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Markdown } from './chat/Markdown';
import { popupOption, popupSurface } from './popup';
import { ToolbarItem } from './shell/slots';
import { ToolbarButton } from './ToolbarButton';

const headingSelector = 'h3, h4, h5, h6';
const matchSelector = '[data-search-match]';

function reveal(target: HTMLElement | undefined, inset: number) {
  const scroller = target?.closest<HTMLElement>('.under-toolbar');
  if (!target || !scroller) return;
  const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  scroller.scrollTo({
    top: scroller.scrollTop + top - inset,
    behavior: reduceMotion ? 'auto' : 'smooth',
  });
}

/** A Markdown document with contents and find controls in its column's toolbar. */
export function MarkdownReader({
  text,
  label,
  layout = 'page',
  end,
}: {
  text: string;
  /** The document type as named in the toolbar, such as `Skill`. */
  label: string;
  layout?: 'page' | 'inspector';
  end?: ReactNode;
}) {
  const article = useRef<HTMLElement>(null);
  const [headings, setHeadings] = useState<{ element: HTMLElement; key: string }[]>([]);
  const [contentsOpen, setContentsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [activeMatch, setActiveMatch] = useState(0);
  const inspector = layout === 'inspector';
  // The two columns have different veil heights, so a jump leaves its target visible below it.
  const inset = inspector ? 64 : 80;

  // biome-ignore lint/correctness/useExhaustiveDependencies: replacing the document replaces its rendered headings.
  useLayoutEffect(() => {
    const occurrences = new Map<string, number>();
    setHeadings(
      Array.from(
        article.current?.querySelectorAll<HTMLElement>(headingSelector) ?? [],
        (element) => {
          const signature = `${element.tagName}-${element.textContent}`;
          const occurrence = occurrences.get(signature) ?? 0;
          occurrences.set(signature, occurrence + 1);
          return { element, key: `${signature}-${occurrence}` };
        },
      ),
    );
  }, [text]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: changes to the document or search options replace the rendered matches.
  useLayoutEffect(() => {
    const matches = article.current?.querySelectorAll<HTMLElement>(matchSelector);
    const count = matches?.length ?? 0;
    setMatchCount(count);
    if (count) reveal(matches?.[Math.min(activeMatch, count - 1)], inset);
    if (!count || activeMatch >= count) setActiveMatch(Math.max(0, count - 1));
  }, [text, query, caseSensitive, activeMatch, inset]);

  const changeQuery = (next: string) => {
    setQuery(next);
    setActiveMatch(0);
  };
  const stepMatch = (direction: -1 | 1) => {
    if (!matchCount) return;
    const next = (activeMatch + direction + matchCount) % matchCount;
    if (next === activeMatch) {
      reveal(article.current?.querySelectorAll<HTMLElement>(matchSelector)[next], inset);
    } else {
      setActiveMatch(next);
    }
  };

  const contentsLabel = `${label} contents`;
  const find = (
    <div className="flex h-full min-w-0 flex-1 items-center gap-1">
      <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center text-muted">
        <Search size={16} strokeWidth={1.5} />
      </span>
      <input
        type="text"
        aria-label={`Search ${label.toLowerCase()}`}
        placeholder={`Search in ${label.toLowerCase()}`}
        value={query}
        onChange={(event) => changeQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            changeQuery('');
          } else if (event.key === 'Enter') {
            event.preventDefault();
            stepMatch(event.shiftKey ? -1 : 1);
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
      />
    </div>
  );
  const contents = (
    <div className="relative flex h-full items-center">
      <ToolbarButton
        icon={ListTree}
        label={contentsLabel}
        expanded={contentsOpen}
        disabled={headings.length === 0}
        onClick={() => setContentsOpen(!contentsOpen)}
      />
      {contentsOpen ? (
        <nav
          aria-label={contentsLabel}
          className={`${popupSurface} absolute top-full z-20 mt-1.5 w-68 max-w-[calc(100vw-2rem)] right-0`}
        >
          <div className="border-b border-glass-edge px-3.5 py-2 text-xs font-medium text-muted">
            Contents
          </div>
          <ul className="max-h-[min(65dvh,22rem)] overflow-y-auto overscroll-contain p-1.5">
            {headings.map(({ element, key }) => {
              const depth = Number(element.tagName.slice(1)) - 2;
              return (
                <li
                  key={key}
                  className={depth > 1 ? 'ml-2.5 border-l border-glass-edge pl-1.5' : ''}
                >
                  <button
                    type="button"
                    className={`${popupOption} text-left leading-snug transition-colors hover:bg-glass-hover hover:text-ink focus-visible:bg-glass-press focus-visible:text-ink ${depth === 1 ? 'font-medium' : 'text-muted'}`}
                    style={{ paddingInlineStart: `${10 + Math.max(0, depth - 2) * 10}px` }}
                    onClick={() => {
                      reveal(element, inset);
                      setContentsOpen(false);
                    }}
                  >
                    <span className="min-w-0 wrap-anywhere">{element.textContent?.trim()}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
    </div>
  );
  const navigation = (
    <div className="flex h-full shrink-0 items-center gap-1">
      {query.trim() ? (
        <span aria-live="polite" className="min-w-8 text-center text-xs tabular-nums text-muted">
          {matchCount ? `${activeMatch + 1}/${matchCount}` : '0/0'}
        </span>
      ) : null}
      <ToolbarButton
        icon={ArrowUp}
        label="Previous match"
        disabled={!matchCount}
        onClick={() => stepMatch(-1)}
      />
      <ToolbarButton
        icon={ArrowDown}
        label="Next match"
        disabled={!matchCount}
        onClick={() => stepMatch(1)}
      />
      <ToolbarButton
        icon={CaseSensitive}
        label="Match case"
        pressed={caseSensitive}
        onClick={() => {
          setCaseSensitive(!caseSensitive);
          setActiveMatch(0);
        }}
      />
      {contents}
      {end}
    </div>
  );

  return (
    <>
      {inspector ? (
        <>
          <ToolbarItem placement="start">{find}</ToolbarItem>
          <ToolbarItem placement="end">{navigation}</ToolbarItem>
        </>
      ) : (
        <ToolbarItem placement="end">
          <div className="flex h-full w-76 max-w-full min-w-0 items-center justify-end gap-1">
            {find}
            {navigation}
          </div>
        </ToolbarItem>
      )}
      <article ref={article} aria-label={`${label} instructions`} className="min-w-0">
        <Markdown
          text={text}
          wrapped
          compact={inspector}
          searchQuery={query}
          searchCaseSensitive={caseSensitive}
          activeSearchMatch={activeMatch}
        />
      </article>
    </>
  );
}
