import type { ReactNode } from 'react';

export function SidebarNav({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav
      aria-label={label}
      className="under-toolbar grid flex-1 grid-cols-1 content-start gap-px overflow-y-auto overscroll-none px-2 pb-2 select-none"
    >
      {children}
    </nav>
  );
}
