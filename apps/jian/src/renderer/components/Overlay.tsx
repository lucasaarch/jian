import { Dialog as BaseDialog } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { ButtonFormContext } from './Button';

export type OverlaySize = 'settings' | 'form' | 'page';
export type OverlayAnimation = 'standard' | 'stepper';

const sizes: Record<OverlaySize, string> = {
  settings: 'flex h-[min(44rem,calc(100dvh-6rem))] w-[min(60rem,calc(100vw-3rem))] overflow-hidden',
  form: 'flex max-h-[calc(100dvh-6rem)] w-[min(36rem,calc(100vw-3rem))] flex-col overflow-hidden',
  page: 'flex max-h-[calc(100dvh-6rem)] w-[min(44rem,calc(100vw-3rem))] flex-col overflow-hidden',
};

const ActionsSlot = createContext<HTMLElement | null | undefined>(undefined);

export function OverlayActions({ children }: { children: ReactNode }) {
  const slot = useContext(ActionsSlot);
  const marker = useRef<HTMLSpanElement>(null);
  const formId = useId();
  const [form, setForm] = useState<string>();

  useEffect(() => {
    const owner = marker.current?.closest('form');
    if (!owner) return;
    owner.id ||= formId;
    setForm(owner.id);
  }, [formId]);

  const actions = (
    <div className="pointer-events-auto flex flex-wrap items-center justify-end gap-2">
      {children}
    </div>
  );

  if (slot === undefined) {
    return (
      <>
        <span ref={marker} hidden />
        <ButtonFormContext.Provider value={form}>{actions}</ButtonFormContext.Provider>
      </>
    );
  }

  return (
    <>
      <span ref={marker} hidden />
      {slot ? (
        <ButtonFormContext.Provider value={form}>
          {createPortal(actions, slot)}
        </ButtonFormContext.Provider>
      ) : null}
    </>
  );
}

export function Overlay({
  open,
  onOpenChange,
  title,
  closeButton = true,
  size = 'settings',
  animation = 'standard',
  bodyScrollable = true,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  closeButton?: boolean;
  animation?: OverlayAnimation;
  size?: OverlaySize;
  /** Content owns its scroll area instead of scrolling the whole dialog body. */
  bodyScrollable?: boolean;
  children: ReactNode;
}) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const duration = animation === 'stepper' ? 'duration-[420ms]' : 'duration-200';
  const easing = animation === 'stepper' ? 'ease-[cubic-bezier(0.22,1,0.36,1)]' : 'ease-out';

  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop
          className={`fixed inset-0 z-40 bg-black/30 backdrop-blur-[3px] transition-opacity ${duration} ${easing} motion-reduce:duration-0 data-ending-style:opacity-0 data-starting-style:opacity-0`}
        />
        <BaseDialog.Popup
          className={`group/overlay fixed top-1/2 left-1/2 z-50 ${sizes[size]} -translate-x-1/2 -translate-y-1/2 rounded-[1.375rem] border border-glass-edge bg-surface/95 text-ink shadow-glass backdrop-blur-xl outline-none transition-[opacity,scale] ${duration} ${easing} motion-reduce:duration-0 data-ending-style:scale-[0.98] data-ending-style:opacity-0 data-starting-style:scale-[0.98] data-starting-style:opacity-0`}
        >
          <BaseDialog.Title className="sr-only">{title}</BaseDialog.Title>
          <ActionsSlot.Provider value={slot}>
            {size === 'settings' ? (
              children
            ) : (
              <div
                className={`min-h-0 overflow-x-hidden ${bodyScrollable ? 'grow overflow-y-auto pb-20' : 'overflow-y-hidden'}`}
              >
                {children}
              </div>
            )}
          </ActionsSlot.Provider>
          {size !== 'settings' ? (
            <div
              ref={setSlot}
              data-overlay-actions
              className="pointer-events-none absolute right-7 bottom-7 left-7 z-10 flex flex-wrap items-center justify-end gap-2 [&>:not(span)]:pointer-events-auto"
            />
          ) : null}
          {closeButton ? (
            <BaseDialog.Close
              aria-label="Close"
              className={`absolute z-10 grid size-8 place-items-center rounded-full text-muted transition-colors hover:bg-glass-hover hover:text-ink ${size === 'settings' ? 'top-3.5 right-3.5' : 'top-6 right-7'}`}
            >
              <X size={16} aria-hidden="true" />
            </BaseDialog.Close>
          ) : null}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
