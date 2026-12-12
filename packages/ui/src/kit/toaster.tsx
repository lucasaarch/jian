'use client';

import { CircleAlert, CircleCheck, CircleX, Info, LoaderCircle } from 'lucide-react';
import type { ComponentProps } from 'react';
import { Toaster as Sonner } from 'sonner';

export { toast } from 'sonner';

type ToasterProps = Pick<ComponentProps<typeof Sonner>, 'offset' | 'theme'>;

export function Toaster({ offset, theme = 'system' }: ToasterProps) {
  return (
    <Sonner
      theme={theme}
      position="top-right"
      offset={offset}
      containerAriaLabel="Notifications"
      gap={10}
      closeButton
      icons={{
        success: <CircleCheck size={16} />,
        error: <CircleX size={16} />,
        warning: <CircleAlert size={16} />,
        info: <Info size={16} />,
      }}
      toastOptions={{
        className: 'jian-toast',
        duration: 5000,
        closeButtonAriaLabel: 'Dismiss notification',
      }}
    />
  );
}

export function ToastAction({
  children,
  loading = false,
  disabled,
  ...props
}: ComponentProps<'button'> & { loading?: boolean }) {
  return (
    <button
      {...props}
      className="jian-toast-action"
      type="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? <LoaderCircle aria-hidden="true" size={13} /> : null}
      {children}
    </button>
  );
}
