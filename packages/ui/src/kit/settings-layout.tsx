'use client';

import { ChevronLeft } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { usePhone } from '../lib/phone';
import { useLayout } from '../lib/stores/layout';
import { PageBody, PageHeading, SectionHeading, surfaceCard } from './page-layout';
import { SidebarShell } from './sidebar-shell';

export type SettingsPage = {
  id: string;
  label: string;
  icon: ReactNode;
  group?: string;
  /** Other words someone may search for it by. */
  keywords?: string[];
  /** One line under the page heading. */
  description?: ReactNode;
  /** At the end of its line: a count, how it stands. */
  trailing?: ReactNode;
};

/**
 * The inside of a page of settings (kit `Page`): the list of settings pages and the open
 * one in a column of cards. The list is the sidebar's width and ground, keeps `--chrome-top`
 * clear for the host's title bar as the sidebar does, and goes away with it. On a phone the list and the open
 * page take turns: it starts on the list, or on the page when `startOnPage` says it was asked for
 * by name.
 */
export function SettingsLayout({
  pages,
  current,
  onSelect,
  startOnPage = false,
  title,
  backLabel = 'Settings',
  action,
  ownHeading = false,
  children,
}: {
  /** What the open page is called, for a page the list does not hold, such as a new one. */
  title?: string;
  /** The way back to the list, on a phone: what the list is called. */
  backLabel?: string;
  /** Across from the way back, for what can be added to the list. */
  action?: ReactNode;
  /** The open page draws its own `PageHeading`, for actions or a way back of its own. */
  ownHeading?: boolean;
  pages: SettingsPage[];
  current: string;
  onSelect: (id: string) => void;
  startOnPage?: boolean;
  children: ReactNode;
}) {
  const [reading, setReading] = useState(startOnPage);
  const phone = usePhone();
  // Put away as the sidebar is, by the same button: a phone has no room beside it to do so.
  const collapsed = useLayout((state) => state.chatList) && !phone;
  const groups = [...new Set(pages.map((page) => page.group ?? ''))];
  const open = pages.find((page) => page.id === current);
  const select = (id: string) => {
    setReading(true);
    onSelect(id);
  };

  return (
    <div data-reading={reading} className="group/settings flex size-full min-w-0">
      <SidebarShell
        label={backLabel}
        hidden={collapsed}
        resizable={!phone}
        className="h-full min-h-0 phone:w-full phone:border-r-0 phone:bg-canvas phone:pb-(--home-gap) phone:group-data-[reading=true]/settings:hidden"
      >
        {/* Keep page navigation on the same inset and rhythm as the normal sidebar. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-2 pt-(--chrome-top) pb-4">
          {action && <div className="mb-2 flex justify-end">{action}</div>}
          <div className="grid min-w-0 content-start gap-2">
            {groups.map((group) => (
              <div key={group} className="grid min-w-0 grid-cols-1 gap-px">
                {group && (
                  <span className="flex h-8 items-center px-2.5 text-xs font-medium text-muted">
                    {group}
                  </span>
                )}
                {pages
                  .filter((page) => (page.group ?? '') === group)
                  .map((page) => (
                    <button
                      key={page.id}
                      type="button"
                      onClick={() => select(page.id)}
                      aria-current={page.id === current ? 'page' : undefined}
                      className="flex h-8 items-center gap-2.5 rounded-inset px-2.5 text-left text-[13px] text-ink/80 transition-colors hover:bg-glass-hover hover:text-ink aria-[current=page]:bg-glass-press aria-[current=page]:text-ink phone:aria-[current=page]:bg-transparent"
                    >
                      <span className="grid size-4 place-items-center text-muted">{page.icon}</span>
                      <span className="min-w-0 flex-1 truncate">{page.label}</span>
                      {page.trailing}
                    </button>
                  ))}
              </div>
            ))}
          </div>
        </div>
      </SidebarShell>
      <PageBody
        label={title ?? open?.label}
        className="phone:group-data-[reading=false]/settings:hidden"
      >
        <button
          type="button"
          onClick={() => setReading(false)}
          className="-ml-1 hidden h-8 w-fit items-center gap-1 text-[13px] text-muted transition-colors hover:text-ink phone:flex"
        >
          <ChevronLeft size={16} />
          {backLabel}
        </button>
        {!ownHeading && (
          <PageHeading title={title ?? open?.label} description={open?.description} />
        )}
        {children}
      </PageBody>
    </div>
  );
}

/**
 * A card of settings on a page, under a quiet title. Its rows are parted by a line. A card whose
 * rows are still being read holds skeleton rows and says so through `loading`.
 */
export function SettingsGroup({
  title,
  note,
  loading,
  children,
}: {
  title?: string;
  /** Said at the right of the title, about the whole card. */
  note?: ReactNode;
  /**
   * For a card read after the page: what it is waiting for while it waits ("Loading keys…"),
   * false once it is not. The status stays in place between the two, so a screen reader hears
   * the change, and stays out of the busy card, whose words a reader holds back.
   */
  loading?: string | false;
  children: ReactNode;
}) {
  return (
    // One column that never outgrows the page: a long line is cut short in its row instead.
    <section className="grid grid-cols-1 gap-2">
      {loading !== undefined && (
        <p role="status" className="sr-only">
          {loading || ''}
        </p>
      )}
      {(title || note) && (
        <SectionHeading title={title}>
          {note && <span className="text-xs text-muted">{note}</span>}
        </SectionHeading>
      )}
      <div
        aria-busy={loading ? true : undefined}
        className={`divide-y divide-glass-edge ${surfaceCard}`}
      >
        {children}
      </div>
    </section>
  );
}

/**
 * One setting: what it is and what it does on the left, its control on the right. A control too
 * large for the end of a row — instructions to write — goes `below`, across the row's width.
 * Where the two cannot share a line, as on a phone, the control drops under the words; a text
 * field there takes the whole line.
 */
export function SettingsRow({
  title,
  description,
  children,
  below,
  labelId,
  descriptionId,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  below?: ReactNode;
  /** Ids for the control to be named and described by. */
  labelId?: string;
  descriptionId?: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 px-4 py-3">
      <div className="flex min-h-8 min-w-0 flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="grid min-w-0 flex-1 basis-44 grid-cols-1 gap-0.5">
          <span id={labelId} className="text-[13px] text-ink">
            {title}
          </span>
          {description && (
            <span id={descriptionId} className="text-xs leading-snug text-muted">
              {description}
            </span>
          )}
        </div>
        {children && (
          <div className="flex shrink-0 items-center gap-2 phone:has-[input:not([type=checkbox])]:basis-full">
            {children}
          </div>
        )}
      </div>
      {below}
    </div>
  );
}
