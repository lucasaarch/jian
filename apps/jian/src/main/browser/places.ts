import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { BrowserPlace } from '../../shared/browser';
import { webAddress } from './address';
import { faviconData } from './favicon';

type Places = { recents: BrowserPlace[]; favorites: BrowserPlace[] };

const KEPT_RECENTS = 30;
const SHOWN_RECENTS = 8;
/** How long a metadata update waits for others before writing, in ms. */
const METADATA_WRITE_MS = 500;

/** The same page however it was reached; a fragment is a place inside it. */
const same = (a: string, b: string) => a.split('#')[0] === b.split('#')[0];

/**
 * The owner's recent pages and favorites, per profile like their logins, in one small file of the
 * app's data. Places are shared across the conversations of one agent.
 */
export class BrowserPlaces {
  private all?: Record<string, Places>;
  private metadataWrite?: NodeJS.Timeout;
  constructor(private readonly file: () => string) {}

  private places(scope: string): Places {
    if (!this.all) {
      try {
        const saved: unknown = JSON.parse(readFileSync(this.file(), 'utf8'));
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error();
        this.all = Object.fromEntries(
          Object.entries(saved).filter(
            ([, places]) =>
              places &&
              ['recents', 'favorites'].every(
                (key) =>
                  Array.isArray(places[key]) &&
                  places[key].every(
                    (place: BrowserPlace) =>
                      typeof place?.title === 'string' &&
                      typeof place.url === 'string' &&
                      webAddress(place.url),
                  ),
              ),
          ),
        );
        for (const { recents, favorites } of Object.values(this.all ?? {})) {
          for (const place of [...recents, ...favorites]) {
            if (!faviconData(place.favicon)) delete place.favicon;
          }
        }
      } catch {
        // No file yet, or one that cannot be read: places are a convenience, and start over.
        this.all = {};
      }
    }
    this.all[scope] ??= { recents: [], favorites: [] };
    return this.all[scope];
  }

  private save() {
    clearTimeout(this.metadataWrite);
    this.metadataWrite = undefined;
    const file = this.file();
    try {
      mkdirSync(dirname(file), { recursive: true });
      // Replaced whole, so a crash leaves the last good file; readable by this user alone.
      writeFileSync(`${file}.tmp`, JSON.stringify(this.all), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch {
      // Held in memory for this run; nothing the owner is doing depends on it.
    }
  }

  private saveSoon() {
    this.metadataWrite ??= setTimeout(() => this.save(), METADATA_WRITE_MS);
    this.metadataWrite.unref();
  }

  visited(scope: string, url: string, title: string) {
    const places = this.places(scope);
    const favicon = this.knownFavicon(places, url);
    places.recents = [
      { url, title, ...(favicon ? { favicon } : {}) },
      ...places.recents.filter((place) => !same(place.url, url)),
    ].slice(0, KEPT_RECENTS);
    this.save();
  }

  /** A page's title arrives after the page does. */
  titled(scope: string, url: string, title: string) {
    const place = this.places(scope).recents.find((candidate) => same(candidate.url, url));
    if (!place || !title || place.title === title) return;
    place.title = title;
    // Not at once: a page can rewrite its title many times a second, and this blocks the app.
    this.saveSoon();
  }

  private knownFavicon({ recents, favorites }: Places, url: string) {
    return (
      recents.find((place) => same(place.url, url))?.favicon ??
      favorites.find((place) => same(place.url, url))?.favicon
    );
  }

  setFavicon(scope: string, url: string, favicon: string) {
    const { recents, favorites } = this.places(scope);
    let changed = false;
    for (const place of [...recents, ...favorites]) {
      if (!same(place.url, url) || place.favicon === favicon) continue;
      place.favicon = favicon;
      changed = true;
    }
    if (changed) this.saveSoon();
    return changed;
  }

  /** What is still waiting to be written, before the app ends. */
  flush() {
    if (this.metadataWrite) this.save();
  }

  /** What a new tab offers: favorites, then recents that are not already among them. */
  view(scope: string) {
    const { recents, favorites } = this.places(scope);
    return {
      favorites,
      recents: recents
        .filter((place) => !favorites.some((favorite) => same(favorite.url, place.url)))
        .slice(0, SHOWN_RECENTS),
    };
  }

  isFavorite(scope: string, url: string) {
    return Boolean(url) && this.places(scope).favorites.some((place) => same(place.url, url));
  }

  setFavorite(scope: string, { url, title }: BrowserPlace, on: boolean) {
    const places = this.places(scope);
    const favicon = this.knownFavicon(places, url);
    places.favorites = places.favorites.filter((known) => !same(known.url, url));
    if (on) places.favorites.unshift({ url, title, ...(favicon ? { favicon } : {}) });
    this.save();
  }

  forget(scope: string, url: string) {
    const places = this.places(scope);
    places.recents = places.recents.filter((place) => !same(place.url, url));
    this.save();
  }

  /** Favorites were chosen, not collected: clearing the history leaves them. */
  clearRecents(scope: string) {
    this.places(scope).recents = [];
    this.save();
  }
}
