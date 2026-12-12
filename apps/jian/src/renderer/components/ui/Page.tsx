import { ChevronLeft, ChevronRight } from 'lucide-react';
import { type ReactNode, useRef } from 'react';

/** Where Back leads, when the page is inside another. */
export interface Outer {
  label: string;
  onGo: () => void;
}

/**
 * A screen of the app that is not a conversation. They are all this one: the same width, the same
 * edge, the name where it always is, what acts on all of it at its right and what narrows it below.
 */
export function Page({
  title,
  leading,
  badge,
  titleActions,
  byline,
  intro,
  outer,
  breadcrumb = false,
  actions,
  toolbar,
  children,
}: {
  title: string;
  /** The mark that comes before this page's title. */
  leading?: ReactNode;
  /** Said beside the title. */
  badge?: ReactNode;
  /** An action that stays beside the title, such as connecting a plugin. */
  titleActions?: ReactNode;
  /** A concise line beneath the title, such as who provides a plugin and what it does. */
  byline?: ReactNode;
  intro?: ReactNode;
  outer?: Outer;
  /** Shows the parent and this page together as a breadcrumb trail. */
  breadcrumb?: boolean;
  actions?: ReactNode;
  toolbar?: ReactNode;
  children?: ReactNode;
}) {
  const toolbarRef = useRef<HTMLDivElement>(null);

  return (
    <div
      className="under-toolbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none"
      onScroll={
        toolbar
          ? ({ currentTarget }) => {
              const bar = toolbarRef.current;
              if (!bar) return;
              const top = currentTarget.getBoundingClientRect().top;
              const inset = Number.parseFloat(getComputedStyle(bar).top);
              const docked =
                currentTarget.scrollTop > 0 && bar.getBoundingClientRect().top - top - inset < 1;
              bar.toggleAttribute('data-docked', docked);
            }
          : undefined
      }
    >
      <div
        className={`mx-auto grid w-full max-w-4xl grid-cols-1 px-6 pt-7 pb-12 ${toolbar ? 'gap-4' : 'gap-6'}`}
      >
        <header className="grid grid-cols-1">
          <div className="grid grid-cols-1 gap-1">
            {outer ? (
              breadcrumb ? (
                <nav aria-label="Breadcrumb" className="mb-1 flex items-center gap-2 text-sm">
                  <button
                    type="button"
                    onClick={outer.onGo}
                    className="-ml-1 rounded-full px-1 text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {outer.label}
                  </button>
                  <ChevronRight size={14} aria-hidden="true" className="text-muted" />
                  <span aria-current="page" className="text-ink">
                    {title}
                  </span>
                </nav>
              ) : (
                <button
                  type="button"
                  onClick={outer.onGo}
                  className="mb-1 -ml-1 flex w-fit items-center gap-1 rounded-full pr-2 text-sm text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <ChevronLeft size={15} aria-hidden="true" /> {outer.label}
                </button>
              )
            ) : null}
            {/* As tall with nothing to do in it as with, so the name never moves. */}
            <div className="flex min-h-9 min-w-0 items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3">
                {leading}
                <div className="grid min-w-0 gap-0">
                  <div className="flex min-w-0 items-center gap-2">
                    <h1 className="min-w-0 text-xl font-semibold tracking-tight wrap-anywhere">
                      {title}
                    </h1>
                    {badge}
                  </div>
                  {byline ? (
                    <div className="min-w-0 truncate text-sm text-muted">{byline}</div>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {titleActions}
                {actions}
              </div>
            </div>
            {intro ? <p className="text-sm leading-relaxed text-muted">{intro}</p> : null}
          </div>
        </header>
        {toolbar ? (
          <div
            ref={toolbarRef}
            className="sticky top-[var(--toolbar,0px)] z-10 isolate flex min-w-0 flex-wrap items-center gap-2 py-1 before:pointer-events-none before:absolute before:-inset-x-6 before:inset-y-0 before:-z-10 data-docked:before:border-b data-docked:before:border-glass-edge data-docked:before:bg-glass data-docked:before:backdrop-blur-xl"
          >
            {toolbar}
          </div>
        ) : null}
        {toolbar && children ? <div className="grid min-w-0 gap-6 pt-2">{children}</div> : children}
      </div>
    </div>
  );
}
