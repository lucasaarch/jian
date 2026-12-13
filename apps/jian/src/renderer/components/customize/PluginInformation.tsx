import { ExternalLink } from 'lucide-react';
import type { OfficialPlugin } from '../../api/local-mcp';

type InformationRow = { label: string; value: string; href?: string };

// These metadata links and the placement of Information follow the Core Rust detail page.
const details: Partial<
  Record<OfficialPlugin['id'], { website: string; privacy: string; terms: string }>
> = {
  github: {
    website: 'https://github.com',
    privacy: 'https://github.com/site/privacy',
    terms: 'https://docs.github.com/en/site-policy/github-terms/github-terms-of-service',
  },
  linear: {
    website: 'https://linear.app',
    privacy: 'https://linear.app/privacy',
    terms: 'https://linear.app/terms',
  },
};

export function PluginInformationSection({
  rows,
  notice,
}: {
  rows: readonly InformationRow[];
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
                  rel="noopener noreferrer"
                  onClick={(event) => {
                    if (!window.jian) return;
                    event.preventDefault();
                    void window.jian.openLink(href).catch(() => {});
                  }}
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

export function PluginInformation({ plugin }: { plugin: OfficialPlugin }) {
  const provider = details[plugin.id];
  const links = [
    { label: 'Website', href: provider?.website },
    { label: 'Privacy policy', href: provider?.privacy },
    { label: 'Terms of service', href: provider?.terms },
    { label: 'Setup documentation', href: plugin.documentation },
  ];
  return (
    <PluginInformationSection
      rows={[
        { label: 'Category', value: plugin.category },
        { label: 'Developer', value: 'Jian' },
        ...links.flatMap(({ label, href }) => (href ? [{ label, value: href, href }] : [])),
      ]}
      notice="When an agent uses a plugin, it may send information from your request to the connected service. The service can read or change data allowed by the connected account, and its privacy policy and terms apply. You can manage or disconnect integrations anytime in Customize → Plugins."
    />
  );
}
