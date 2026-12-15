import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BrowserTab } from '../../shared/browser';
import { webAddress } from './address';

export interface SavedBrowserTabs {
  key: string;
  profile: string;
  tabs: BrowserTab[];
  activeId?: string;
}

const KEPT_CONVERSATIONS = 100;
const WRITE_AFTER_MS = 500;

/** Only addresses and titles are kept. Restoring the file does not start any renderers. */
export class BrowserTabsFile {
  private timer?: NodeJS.Timeout;
  private latest?: () => SavedBrowserTabs[];

  constructor(private readonly file: string) {}

  read(): SavedBrowserTabs[] {
    try {
      const saved: unknown = JSON.parse(readFileSync(this.file, 'utf8'));
      if (!Array.isArray(saved)) return [];
      return saved
        .slice(-KEPT_CONVERSATIONS)
        .filter(
          (entry: SavedBrowserTabs) =>
            typeof entry?.key === 'string' &&
            typeof entry.profile === 'string' &&
            Array.isArray(entry.tabs) &&
            entry.tabs.every(
              (tab) =>
                typeof tab?.id === 'string' &&
                typeof tab.title === 'string' &&
                (tab.url === '' || (typeof tab.url === 'string' && webAddress(tab.url))),
            ),
        );
    } catch {
      return [];
    }
  }

  save(current: () => SavedBrowserTabs[]) {
    this.latest = current;
    this.timer ??= setTimeout(() => this.flush(), WRITE_AFTER_MS);
    this.timer.unref();
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.latest) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(`${this.file}.tmp`, JSON.stringify(this.latest().slice(-KEPT_CONVERSATIONS)), {
        mode: 0o600,
      });
      renameSync(`${this.file}.tmp`, this.file);
    } catch {
      // The browser stays usable if restoring its tabs on the next launch is unavailable.
    }
    this.latest = undefined;
  }
}
