import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { createPortal } from 'react-dom';

export type OverlaySize = 'settings' | 'form' | 'page' | 'palette' | 'compact';
export type OverlayAnimation = 'standard' | 'stepper';

const sizes: Record<OverlaySize, string> = {
  settings: 'flex h-[min(44rem,calc(100dvh-6rem))] w-[min(60rem,calc(100vw-3rem))] overflow-hidden',
  form: 'flex max-h-[calc(100dvh-6rem)] w-[min(36rem,calc(100vw-3rem))] flex-col overflow-hidden',
  compact:
    'flex max-h-[calc(100dvh-3rem)] w-[min(23rem,calc(100vw-2rem))] flex-col overflow-hidden',
  page: 'flex max-h-[calc(100dvh-6rem)] w-[min(44rem,calc(100vw-3rem))] flex-col overflow-hidden',
  palette:
    'flex max-h-[min(34rem,calc(100dvh-var(--palette-top)-1.5rem))] w-[min(36rem,calc(100vw-2rem))] flex-col overflow-hidden',
};

const ActionsSlot = createContext<HTMLElement | null | undefined>(undefined);

export function OverlayActions({ children }: { children: ReactNode }) {
  const slot = useContext(ActionsSlot);
  const actions = (
    <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">
      {children}
    </div>
  );
  return slot ? createPortal(actions, slot) : slot === undefined ? actions : null;
}

export function Overlay({
  open,
  onOpenChange,
  onExitComplete,
  title,
  initialFocus,
  closeButton = true,
  size = 'settings',
  animation = 'standard',
  bodyScrollable = true,
  veilActions = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onExitComplete?: () => void;
  title: string;
  initialFocus?: BaseDialog.Popup.Props['initialFocus'];
  closeButton?: boolean;
  animation?: OverlayAnimation;
  size?: OverlaySize;
  /** Content owns its scroll area instead of scrolling the whole dialog body. */
  bodyScrollable?: boolean;
  veilActions?: boolean;
  children: ReactNode;
}) {
  const hasActionSlot = size === 'form' || size === 'page';
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const transition =
    animation === 'stepper'
      ? 'duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)]'
      : 'duration-[240ms] ease-[cubic-bezier(0.22,1,0.36,1)] data-ending-style:duration-[180ms] data-ending-style:ease-in';

  return (
    <BaseDialog.Root
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(next) => {
        if (!next) onExitComplete?.();
      }}
    >
      <BaseDialog.Portal>
        <BaseDialog.Backdrop
          data-native-page-cover=""
          className={`fixed inset-0 z-40 bg-black/30 backdrop-blur-[3px] transition-opacity ${transition} motion-reduce:transition-none starting:opacity-0 data-ending-style:opacity-0 data-starting-style:opacity-0`}
        />
        <BaseDialog.Popup
          initialFocus={initialFocus}
          className={`group/overlay fixed left-1/2 z-50 ${sizes[size]} -translate-x-1/2 ${size === 'palette' ? 'top-(--palette-top) [--palette-top:min(14dvh,7rem)]' : 'top-1/2 -translate-y-1/2'} rounded-panel border border-glass-edge bg-floating/95 text-ink shadow-glass backdrop-blur-xl outline-none transition-[opacity,scale] ${transition} motion-reduce:transition-none starting:scale-[0.98] starting:opacity-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0`}
        >
          <BaseDialog.Title className="sr-only">{title}</BaseDialog.Title>
          <ActionsSlot.Provider value={slot}>
            {size === 'settings' || size === 'palette' ? (
              children
            ) : (
              <div
                className={`min-h-0 overflow-x-hidden ${bodyScrollable ? `grow overflow-y-auto ${hasActionSlot ? 'pb-20' : ''}` : 'overflow-y-hidden'}`}
              >
                {children}
              </div>
            )}
          </ActionsSlot.Provider>
          {veilActions && hasActionSlot ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-24 bg-linear-to-t from-floating via-floating/95 via-60% to-floating/0"
            />
          ) : null}
          {hasActionSlot ? (
            <div
              ref={setSlot}
              data-overlay-actions
              className="pointer-events-none absolute right-7 bottom-7 left-7 z-10 flex flex-wrap items-center justify-end gap-2 [&>:not(span)]:pointer-events-auto"
            />
          ) : null}
          {closeButton ? (
            <BaseDialog.Close
              aria-label="Close"
              className={`absolute z-10 grid size-8 place-items-center rounded-full text-muted transition-colors hover:bg-glass-hover hover:text-ink ${size === 'settings' || size === 'compact' ? 'top-3.5 right-3.5' : 'top-6 right-7'}`}
            >
              <X size={16} aria-hidden="true" />
            </BaseDialog.Close>
          ) : null}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
