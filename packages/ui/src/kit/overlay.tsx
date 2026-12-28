'use client';

import { Dialog } from '@base-ui/react/dialog';
import {
  createContext,
  type ReactNode,
  type Ref,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { OverlayForm } from './action';
import { useScrollGutter } from './use-scroll-gutter';

/**
 * On a phone a room or a page fills the screen, clear of the status bar and home indicator; with
 * the keyboard open, only the part of it left above the keys, so its last field can scroll into
 * sight (`--visible-*`, lib/viewport.ts).
 */
const fullScreen =
  'phone:inset-x-0 phone:top-(--visible-top,0px) phone:h-(--visible-height,100%) phone:w-full phone:max-h-none phone:translate-0 phone:rounded-none phone:border-0 phone:bg-canvas phone:pt-[env(safe-area-inset-top)] phone:pb-(--home-inset)';

const sizes = {
  // A room of pages lays its sidebar and page side by side, each filling the height.
  settings: `flex flex-col h-[min(44rem,calc(100dvh-6rem))] w-[min(60rem,calc(100vw-3rem))] overflow-hidden ${fullScreen}`,
  // A form rises from the bottom on a phone, where the thumb is, as tall as it needs; over the
  // keyboard while it is open, or its fields would be under the keys with no way to scroll to them.
  form: 'flex flex-col max-h-[calc(100dvh-6rem)] w-[min(36rem,calc(100vw-3rem))] overflow-hidden phone:top-auto phone:bottom-(--keyboard-inset,0px) phone:left-0 phone:w-full phone:max-h-[calc(var(--visible-height,100dvh)-env(safe-area-inset-top)-1rem)] phone:translate-0 phone:rounded-b-none phone:pb-(--home-inset)',
  compact:
    'flex flex-col max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] overflow-hidden phone:top-auto phone:bottom-(--keyboard-inset,0px) phone:left-0 phone:w-full phone:max-h-[calc(var(--visible-height,100dvh)-env(safe-area-inset-top)-1rem)] phone:translate-0 phone:rounded-b-none phone:pb-(--home-inset)',
  page: `flex flex-col max-h-[calc(100dvh-6rem)] w-[min(44rem,calc(100vw-3rem))] overflow-hidden ${fullScreen}`,
  // A comparison gives each reader its own scroll area.
  comparison: `flex flex-col h-[min(52rem,calc(100dvh-3rem))] w-[min(78rem,calc(100vw-3rem))] overflow-hidden ${fullScreen}`,
  palette:
    'glass-dialog fixed flex max-h-[80dvh] flex-col top-[14vh] left-1/2 w-[min(34rem,calc(100vw-3rem))] -translate-x-1/2 overflow-hidden text-ink',
  media: 'fixed inset-x-0 top-0 flex h-(--app-height,100dvh) flex-col text-white',
  presentation: 'fixed inset-0 flex flex-col overflow-hidden bg-black text-white',
};

const pane = 'glass-dialog fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-ink';
const fade =
  'transition-opacity duration-200 motion-reduce:transition-none starting:opacity-0 data-ending-style:opacity-0 data-starting-style:opacity-0';
const shrink =
  'transition-[opacity,scale] duration-200 motion-reduce:transition-none starting:opacity-0 starting:scale-[0.98] data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0';

const HeadingSlot = createContext<HTMLElement | null | undefined>(undefined);
const ActionsSlot = createContext<HTMLElement | null | undefined>(undefined);

/** A dialog can put a richer heading in the shared header. */
export function OverlayHeading({ children }: { children: ReactNode }) {
  const slot = useContext(HeadingSlot);
  if (slot === undefined) return children;
  return slot && createPortal(children, slot);
}

/** Places actions in the footer and associates submit buttons with their form. */
export function OverlayActions({ children }: { children: ReactNode }) {
  const slot = useContext(ActionsSlot);
  const marker = useRef<HTMLSpanElement>(null);
  const named = useId();
  const [form, setForm] = useState<string>();
  useLayoutEffect(() => {
    const owner = marker.current?.closest('form');
    if (!owner) return;
    owner.id ||= named;
    setForm(owner.id);
  }, [named]);

  return (
    <>
      <span ref={marker} hidden />
      {slot === undefined ? (
        <div className="flex flex-wrap items-center justify-end gap-2">{children}</div>
      ) : (
        slot &&
        createPortal(
          <OverlayForm.Provider value={form ? { form } : {}}>{children}</OverlayForm.Provider>,
          slot,
        )
      )}
    </>
  );
}

/** The shared modal shell. The content scrolls between its title and actions. */
export function Overlay({
  open,
  onOpenChange,
  onOpenChangeComplete,
  title,
  size = 'settings',
  popupRef,
  initialFocus,
  dismissible = true,
  onClick,
  onKeyDown,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  /** Accessible name and default visible title. */
  title: string;
  /**
   * `settings`, a room of pages; `form`, as wide as one form and as tall as it is; `page`, one
   * page of settings with no pages beside it.
   */
  size?: keyof typeof sizes;
  popupRef?: Ref<HTMLDivElement>;
  dismissible?: boolean;
  initialFocus?: Dialog.Popup.Props['initialFocus'];
  onClick?: Dialog.Popup.Props['onClick'];
  onKeyDown?: Dialog.Popup.Props['onKeyDown'];
  children: ReactNode;
}) {
  const [heading, setHeading] = useState<HTMLDivElement | null>(null);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const centered =
    size === 'form' ||
    size === 'compact' ||
    size === 'page' ||
    size === 'settings' ||
    size === 'comparison';
  const scroll = size === 'form' || size === 'compact' || size === 'page' || size === 'palette';
  const backdrop =
    size === 'media'
      ? 'bg-black/88 backdrop-blur-[6px]'
      : size === 'palette'
        ? 'bg-black/10'
        : size === 'presentation'
          ? 'bg-black'
          : 'bg-black/25 backdrop-blur-[3px]';
  const headerSpacing = centered ? 'overlay-inset pt-5 pb-3' : 'px-4 py-3';
  const footerSpacing = centered ? 'overlay-inset pt-4 pb-5' : 'px-4 py-3';
  const page = useScrollGutter(!!footer && scroll);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next || dismissible) onOpenChange(next);
      }}
      onOpenChangeComplete={onOpenChangeComplete}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={`fixed inset-0 z-40 ${backdrop} ${fade}`} />
        <Dialog.Popup
          ref={popupRef}
          onClick={onClick}
          onKeyDown={onKeyDown}
          // A page is read from its top: focus on its first link or its button at the end would
          // open it scrolled down to it, and focus here lets the keys scroll it. A form and a room
          // start on their first control.
          initialFocus={
            initialFocus ??
            ((interaction) => {
              if (size === 'page' || size === 'comparison' || interaction === 'touch')
                return page.current;
              return (
                page.current?.querySelector<HTMLElement>(
                  'input:not([type="hidden"]):not([hidden]):enabled, textarea:enabled, select:enabled, button:enabled, a[href]',
                ) ?? true
              );
            })
          }
          className={`group/overlay z-50 ${centered ? pane : ''} ${sizes[size]} outline-none ${size === 'presentation' ? fade : shrink}`}
        >
          <HeadingSlot.Provider value={heading}>
            <ActionsSlot.Provider value={footer}>
              <header
                data-overlay-header
                className={`group/heading flex shrink-0 items-start gap-3 ${headerSpacing} ${size === 'media' ? 'pt-[calc(var(--title-bar,0px)+0.75rem)]' : ''}`}
              >
                <div className="min-w-0 flex-1 self-center">
                  <Dialog.Title className="text-lg font-semibold tracking-tight wrap-anywhere group-has-[[data-overlay-heading]:not(:empty)]/heading:sr-only">
                    {title}
                  </Dialog.Title>
                  <div ref={setHeading} data-overlay-heading />
                </div>
              </header>
              <div
                data-overlay-content
                ref={page}
                tabIndex={-1}
                className={`min-h-0 min-w-0 flex-1 outline-none ${scroll ? 'scroll-inset overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable_both-edges]' : 'overflow-hidden'}`}
              >
                {scroll ? (
                  <div className="mx-[calc(-1*var(--scroll-gutter,0px))]">{children}</div>
                ) : (
                  children
                )}
              </div>
              <footer
                ref={setFooter}
                data-overlay-footer
                className={`flex shrink-0 flex-wrap items-center justify-end gap-2 empty:hidden ${footerSpacing}`}
              />
            </ActionsSlot.Provider>
          </HeadingSlot.Provider>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
