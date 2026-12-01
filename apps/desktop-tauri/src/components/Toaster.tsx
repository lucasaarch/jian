import { CircleCheck, CircleX } from 'lucide-react';
import { Toaster as SonnerToaster } from 'sonner';

export function Toaster() {
  return (
    <SonnerToaster
      position="top-right"
      // Below the 2.75rem toolbar, so a toast never covers the window controls.
      offset={{ top: '3.5rem', right: 'calc(1rem + var(--beside, 0px))' }}
      mobileOffset={{ top: '3.5rem' }}
      containerAriaLabel="Notifications"
      closeButton
      icons={{
        success: <CircleCheck size={18} aria-hidden="true" />,
        error: <CircleX size={18} aria-hidden="true" />,
      }}
      toastOptions={{
        className: 'jian-toast',
        closeButtonAriaLabel: 'Dismiss notification',
      }}
    />
  );
}
