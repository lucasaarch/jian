'use client';

import { useNavigation } from '../platform/navigation';

type Crumb = { label: string; href: string };

export function Breadcrumbs({ parents, current }: { parents: Crumb[]; current: string }) {
  const { Link } = useNavigation();
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
      {parents.map(({ label, href }) => (
        <div key={href} className="flex min-w-0 max-w-[40%] items-center gap-2 text-muted">
          <Link
            href={href}
            title={label}
            className="pointer-events-auto min-w-0 truncate py-1 transition-colors hover:text-ink"
          >
            {label}
          </Link>
          <span aria-hidden="true" className="opacity-60">
            /
          </span>
        </div>
      ))}
      <span aria-current="page" title={current} className="min-w-0 truncate font-medium text-ink">
        {current}
      </span>
    </nav>
  );
}
