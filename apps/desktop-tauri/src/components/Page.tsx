import { ChevronLeft } from 'lucide-react';
import type { ReactNode } from 'react';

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
  badge,
  intro,
  outer,
  actions,
  toolbar,
  children,
}: {
  title: string;
  /** Said beside the title. */
  badge?: ReactNode;
  intro?: string;
  outer?: Outer;
  actions?: ReactNode;
  toolbar?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="under-toolbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none">
      <div className="mx-auto grid w-full max-w-4xl grid-cols-1 gap-9 px-6 pt-9 pb-16">
        <header className="grid grid-cols-1 gap-5">
          <div className="grid grid-cols-1 gap-1">
            {outer ? (
              <button
                type="button"
                onClick={outer.onGo}
                className="mb-1 -ml-1 flex w-fit items-center gap-1 rounded-full pr-2 text-[13px] text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
              >
                <ChevronLeft size={15} aria-hidden="true" /> {outer.label}
              </button>
            ) : null}
            {/* As tall with nothing to do in it as with, so the name never moves. */}
            <div className="flex min-h-9 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                <h1 className="min-w-0 text-2xl font-semibold tracking-tight wrap-anywhere">
                  {title}
                </h1>
                {badge}
              </div>
              {actions ? <div className="flex items-center gap-1">{actions}</div> : null}
            </div>
            {intro ? <p className="text-sm leading-relaxed text-muted">{intro}</p> : null}
          </div>
          {toolbar ? <div className="flex min-w-0 items-center gap-2">{toolbar}</div> : null}
        </header>
        {children}
      </div>
    </div>
  );
}
