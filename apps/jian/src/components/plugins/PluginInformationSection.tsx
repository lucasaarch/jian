import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';

export interface PluginInformationRow {
  label: string;
  value: ReactNode;
  href?: string;
}

/** The aligned metadata table and data notice shared by plugin detail pages. */
export function PluginInformationSection({
  rows,
  notice,
}: {
  rows: PluginInformationRow[];
  notice: string;
}) {
  return (
    <section aria-label="Information" className="grid min-w-0 gap-3">
      <h2 className="text-sm font-medium">Information</h2>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] items-center gap-x-4 gap-y-1">
        {rows.map(({ label, value, href }) => (
          <div key={label} className="contents">
            <dt className="flex min-h-9 items-center text-sm text-muted">{label}</dt>
            <dd className="flex min-h-9 min-w-0 items-center text-sm text-ink">
              {href ? (
                <a
                  className="inline-flex min-w-0 items-center gap-1 text-ink transition-colors hover:text-muted"
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                >
                  <span className="truncate">{value}</span>
                  <ExternalLink size={13} aria-hidden="true" className="shrink-0" />
                </a>
              ) : (
                value
              )}
            </dd>
          </div>
        ))}
      </dl>
      <p className="max-w-4xl text-sm leading-relaxed text-muted">{notice}</p>
    </section>
  );
}
