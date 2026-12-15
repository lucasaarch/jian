import { Globe, Star, X } from 'lucide-react';
import { useState } from 'react';
import type { BrowserPlace } from '../../../../shared/browser';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { ToolbarButton } from '../../ui/ToolbarButton';
import { Tooltip } from '../../ui/Tooltip';

function siteHost(url: string) {
  return URL.parse(url)?.hostname.replace(/^www\./, '') || url;
}

function SiteIcon({ favicon, fill = false }: { favicon?: string; fill?: boolean }) {
  const [failed, setFailed] = useState<string>();
  return favicon && failed !== favicon ? (
    <img
      alt=""
      src={favicon}
      className={`${fill ? 'size-full' : 'size-6'} shrink-0 object-contain`}
      onError={() => setFailed(favicon)}
    />
  ) : (
    <Globe aria-hidden="true" size={18} strokeWidth={1.5} className="shrink-0 text-muted" />
  );
}

export function BrowserStart({
  favorites,
  recents,
  onNavigate,
  onFavorite,
  onForget,
}: {
  favorites: BrowserPlace[];
  recents: BrowserPlace[];
  onNavigate: (address: string) => void;
  onFavorite: (place: BrowserPlace, on: boolean) => void;
  onForget: (address: string) => void;
}) {
  return (
    <div className="h-full overflow-y-auto overscroll-contain">
      <div className="mx-auto grid min-h-full w-full max-w-lg content-center gap-6 px-5 py-8">
        <div className="grid justify-items-center pb-2">
          <EmptyState
            icon={Globe}
            title="Start browsing"
            description="Enter a URL or search term in the address bar."
          />
        </div>

        {favorites.length > 0 ? (
          <section aria-label="Favorites" className="grid min-w-0 gap-2">
            <h2 className="text-sm font-semibold text-ink">Favorites</h2>
            <ul className="flex flex-wrap gap-2">
              {favorites.map((place) => {
                const name = place.title || siteHost(place.url);
                return (
                  <li key={place.url}>
                    <Tooltip label={name}>
                      <button
                        type="button"
                        aria-label={name}
                        className={`grid size-12 place-items-center overflow-hidden rounded-composer ${place.favicon ? '' : 'bg-panel'} transition-colors hover:bg-glass-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:bg-glass-press`}
                        onClick={() => onNavigate(place.url)}
                      >
                        <SiteIcon favicon={place.favicon} fill />
                      </button>
                    </Tooltip>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}

        {recents.length > 0 ? (
          <section aria-label="Recent sites" className="grid min-w-0 gap-2">
            <h2 className="text-sm font-semibold text-ink">Recent sites</h2>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,12rem),1fr))] gap-2">
              {recents.map((place) => {
                const host = siteHost(place.url);
                return (
                  <li key={place.url} className="min-w-0">
                    <Card
                      padding="none"
                      className="flex items-center gap-0.5 pr-1.5 hover:bg-glass-hover"
                    >
                      <button
                        type="button"
                        title={place.url}
                        aria-label={place.title || host}
                        className="flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-panel p-2 text-left text-xs text-ink focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent"
                        onClick={() => onNavigate(place.url)}
                      >
                        <span className="grid size-9 shrink-0 place-items-center rounded-control bg-glass-press">
                          <SiteIcon favicon={place.favicon} />
                        </span>
                        <span className="grid min-w-0 gap-0.5">
                          <span className="truncate font-medium">{place.title || host}</span>
                          {place.title ? <span className="truncate text-muted">{host}</span> : null}
                        </span>
                      </button>
                      <ToolbarButton
                        compact
                        icon={Star}
                        label="Add to favorites"
                        onClick={() => onFavorite(place, true)}
                      />
                      <ToolbarButton
                        compact
                        icon={X}
                        label="Forget recent site"
                        onClick={() => onForget(place.url)}
                      />
                    </Card>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  );
}
