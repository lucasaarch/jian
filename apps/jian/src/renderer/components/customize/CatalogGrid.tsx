import type { ReactNode } from 'react';

/** Match the Core Rust catalog: two columns when the content area, not the window, has room. */
export function CatalogGrid({ children }: { children: ReactNode }) {
  return (
    <div className="@container">
      <div className="grid grid-cols-2 items-stretch gap-3 @max-[44rem]:grid-cols-1">
        {children}
      </div>
    </div>
  );
}
