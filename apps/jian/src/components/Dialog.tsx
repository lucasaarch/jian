import type { ReactNode } from 'react';
import { Overlay } from './Overlay';

export type DialogSize = 'form' | 'page';
export type DialogAnimation = 'standard' | 'stepper';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  closeButton?: boolean;
  size?: DialogSize;
  animation?: DialogAnimation;
  /** Content owns its scroll area instead of scrolling the whole dialog body. */
  bodyScrollable?: boolean;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  children,
  closeButton = true,
  size = 'form',
  animation = 'standard',
  bodyScrollable = true,
}: DialogProps) {
  return (
    <Overlay
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      closeButton={closeButton}
      size={size}
      animation={animation}
      bodyScrollable={bodyScrollable}
    >
      {children}
    </Overlay>
  );
}
