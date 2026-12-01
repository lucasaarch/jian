import { Globe, Search, Star, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { type useBrowser, usePlaces } from '../../hooks/useBrowser';
import { placeOf } from '../../lib/addresses';
import type { BrowserPlace } from '../../platform/desktop';

/** A new tab: where to go, and the pages the person keeps coming back to. */
export function BrowserStart({
  conversation,
  agentName,
  browser,
}: {
  conversation: string;
  agentName: string;
  browser: ReturnType<typeof useBrowser>;
}) {
  const places = usePlaces(conversation);
  const [typed, setTyped] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const { state } = browser;
  const made = state?.active != null;
  // A tab the person asked for is there to type in. With none yet, what they were typing goes on.
  useEffect(() => {
    if (made) field.current?.focus();
  }, [made]);
  const rows = (list: BrowserPlace[], favorite: boolean) =>
    list.map((place) => (
      <PlaceRow
        key={place.url}
        place={place}
        favorite={favorite}
        onOpen={() => browser.go(place.url)}
        onFavorite={() => browser.setFavorite(place, !favorite)}
        onForget={favorite ? undefined : () => browser.forget(place.url)}
      />
    ));
  const empty = places && places.favorites.length === 0 && places.recents.length === 0;

  return (
    <div className="absolute inset-0 overflow-y-auto overscroll-none px-5 pt-12 pb-8">
      <div className="mx-auto grid w-full max-w-md grid-cols-1 gap-6">
        <form
          className="relative"
          onSubmit={(event) => {
            event.preventDefault();
            if (typed.trim()) browser.go(typed);
          }}
        >
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-muted"
          />
          <input
            ref={field}
            aria-label="Search or type an address"
            placeholder="Search or type an address"
            value={typed}
            onChange={(event) => setTyped(event.currentTarget.value)}
            onKeyDown={(event) => {
              // Or it would close the column.
              if (event.key === 'Escape') event.stopPropagation();
            }}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            className="h-10 w-full rounded-full border border-glass-edge bg-glass-hover pr-4 pl-9 text-[13px] text-ink outline-none transition-colors placeholder:text-muted focus:border-ink/25"
          />
        </form>
        {places?.favorites.length ? (
          <Places name="Favorites">{rows(places.favorites, true)}</Places>
        ) : null}
        {places?.recents.length ? (
          <Places name="Recents">{rows(places.recents, false)}</Places>
        ) : null}
        {empty ? (
          <p className="px-2.5 text-center text-[13px] leading-relaxed text-muted">
            The pages you go to are here the next time. {agentName} can open them too, and reads
            what you have open.
          </p>
        ) : null}
      </div>
    </div>
  );
}

function Places({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <section aria-label={name} className="grid min-w-0 grid-cols-1">
      <h3 className="px-2.5 pb-1 text-xs text-muted">{name}</h3>
      <ul className="grid min-w-0 grid-cols-1 gap-0.5">{children}</ul>
    </section>
  );
}

const side =
  'grid size-6 place-items-center rounded-full text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent';

/** A page to go back to: what it is called and where it is, and beside it the way to keep or drop it. */
function PlaceRow({
  place,
  favorite,
  onOpen,
  onFavorite,
  onForget,
}: {
  place: BrowserPlace;
  favorite: boolean;
  onOpen: () => void;
  onFavorite: () => void;
  onForget?: () => void;
}) {
  const where = placeOf(place.url);
  const name = place.title || where;
  return (
    <li className="group flex min-w-0 items-center rounded-lg transition-colors hover:bg-glass-hover">
      <button
        type="button"
        title={place.url}
        onClick={onOpen}
        className="flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-lg pl-2.5 text-left text-[13px] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <Globe size={14} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-muted" />
        <span className="max-w-[60%] shrink-0 truncate">{name}</span>
        <span className="min-w-0 truncate text-xs text-muted">{where}</span>
      </button>
      <span className="flex shrink-0 items-center pr-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
        <button
          type="button"
          aria-label={favorite ? `Remove ${name} from favorites` : `Add ${name} to favorites`}
          onClick={onFavorite}
          className={side}
        >
          <Star size={13} aria-hidden="true" className={favorite ? 'fill-current text-ink' : ''} />
        </button>
        {onForget ? (
          <button
            type="button"
            aria-label={`Remove ${name} from recents`}
            onClick={onForget}
            className={side}
          >
            <X size={13} aria-hidden="true" />
          </button>
        ) : null}
      </span>
    </li>
  );
}
