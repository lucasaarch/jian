import type { ReactNode } from 'react';

/** Match the Core Rust catalog: two columns when the content area, not the window, has room. */
export function CatalogGrid({
  children,
  catalog = false,
}: {
  children: ReactNode;
  catalog?: boolean;
}) {
  return (
    <div className="@container">
      <div
        className={`grid grid-cols-2 items-stretch @max-[44rem]:grid-cols-1 ${catalog ? 'gap-x-10' : 'gap-3'}`}
      >
        {children}
      </div>
    </div>
  );
}
