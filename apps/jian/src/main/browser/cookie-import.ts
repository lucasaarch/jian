import { execFile } from 'node:child_process';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Session } from 'electron';
import { getDomain } from 'tldts';
import type { CookieSource, CookieSourceId } from '../../shared/browser';

type ImportedCookie = {
  host: string;
  name: string;
  value: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires?: number;
  sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict';
};

const SUPPORT = join(homedir(), 'Library', 'Application Support');
const CHROME_ROOT = join(SUPPORT, 'Google', 'Chrome');
const SAFARI_FILES = [
  join(homedir(), 'Library/Containers/com.apple.Safari/Data/Library/Cookies/Cookies.binarycookies'),
  join(homedir(), 'Library/Cookies/Cookies.binarycookies'),
];
const CHROMIUM_EPOCH = 11_644_473_600;
const SAFARI_EPOCH = 978_307_200;
const SAME_SITE = { 0: 'no_restriction', 1: 'lax', 2: 'strict' } as const;

/** Find the active Chrome profile, falling back to Default when Local State is unavailable. */
async function chromeCookieFile() {
  let profile = 'Default';
  try {
    const state = JSON.parse(await readFile(join(CHROME_ROOT, 'Local State'), 'utf8'));
    const lastUsed = state?.profile?.last_used;
    if (
      typeof lastUsed === 'string' &&
      basename(lastUsed) === lastUsed &&
      lastUsed !== '.' &&
      lastUsed !== '..'
    ) {
      profile = lastUsed;
    }
  } catch {
    // A missing state file is common when Chrome uses its default profile.
  }

  return [
    join(CHROME_ROOT, profile, 'Network', 'Cookies'),
    join(CHROME_ROOT, profile, 'Cookies'),
  ].find(existsSync);
}

/** Only expose browser sources on macOS, where both supported cookie formats are available. */
export async function listCookieSources(): Promise<CookieSource[]> {
  if (process.platform !== 'darwin') return [];
  const sources: CookieSource[] = [];
  if (await chromeCookieFile()) sources.push({ id: 'chrome', name: 'Chrome' });
  if (SAFARI_FILES.some(existsSync)) sources.push({ id: 'safari', name: 'Safari' });
  return sources;
}

/** Read Chrome's encryption key from macOS Keychain without logging it or cookie values. */
function chromePassword() {
  return new Promise<string>((resolve, reject) => {
    execFile(
      'security',
      ['find-generic-password', '-w', '-s', 'Chrome Safe Storage'],
      { timeout: 30_000, maxBuffer: 4096 },
      (error, stdout) => {
        if (error) reject(new Error('macOS Keychain did not allow Jian to read Chrome cookies.'));
        else resolve(stdout.trim());
      },
    );
  });
}

function decryptChromeValue(encrypted: Uint8Array, key: Buffer, version: number) {
  const data = Buffer.from(encrypted);
  if (data.subarray(0, 3).toString() !== 'v10') return null;
  const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  const plain = Buffer.concat([decipher.update(data.subarray(3)), decipher.final()]);
  return (version >= 24 ? plain.subarray(32) : plain).toString('utf8');
}

/** Read Chrome's SQLite cookie store in read-only mode while it coordinates active WAL writes. */
export async function readChromeCookies(
  file: string,
  password: string,
  now = Date.now() / 1000,
): Promise<ImportedCookie[]> {
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(file, { readOnly: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') {
      throw new Error(
        'macOS did not let Jian read Chrome cookies. Give Jian Full Disk Access in System Settings, then retry.',
      );
    }
    throw error;
  }

  try {
    const key = pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
    const version = Number(
      (
        database.prepare("select value from meta where key = 'version'").get() as
          | { value: string }
          | undefined
      )?.value ?? 0,
    );
    const query = database.prepare(
      'select host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite from cookies',
    );
    query.setReadBigInts(true);
    const rows = query.all() as Array<{
      host_key: string;
      name: string;
      value: string;
      encrypted_value: Uint8Array;
      path: string;
      expires_utc: bigint;
      is_secure: bigint;
      is_httponly: bigint;
      samesite: bigint;
    }>;

    return rows.flatMap((row) => {
      const expires = row.expires_utc
        ? Number(row.expires_utc / 1_000_000n) - CHROMIUM_EPOCH
        : undefined;
      if (expires !== undefined && expires <= now) return [];

      let value: string | null = row.value;
      if (!value && row.encrypted_value.length) {
        try {
          value = decryptChromeValue(row.encrypted_value, key, version);
        } catch {
          value = null;
        }
      }
      if (value === null) return [];

      return [
        {
          host: row.host_key,
          name: row.name,
          value,
          path: row.path,
          secure: Boolean(row.is_secure),
          httpOnly: Boolean(row.is_httponly),
          ...(expires !== undefined ? { expires } : {}),
          sameSite: SAME_SITE[Number(row.samesite) as keyof typeof SAME_SITE] ?? 'unspecified',
        },
      ];
    });
  } finally {
    database.close();
  }
}

/** Safari stores cookies in big-endian pages containing little-endian records and strings. */
export function parseSafariCookies(file: Buffer, now = Date.now() / 1000): ImportedCookie[] {
  if (file.subarray(0, 4).toString('latin1') !== 'cook') {
    throw new Error('Safari returned an unrecognized cookie file.');
  }

  const pages = file.readUInt32BE(4);
  const cookies: ImportedCookie[] = [];
  let start = 8 + pages * 4;

  for (let page = 0; page < pages; page += 1) {
    const size = file.readUInt32BE(8 + page * 4);
    const data = file.subarray(start, start + size);
    start += size;
    const count = data.readUInt32LE(4);

    for (let index = 0; index < count; index += 1) {
      const at = data.readUInt32LE(8 + index * 4);
      const text = (field: number) => {
        const from = at + data.readUInt32LE(at + field);
        const end = data.indexOf(0, from);
        return data.toString('utf8', from, end < 0 ? undefined : end);
      };
      const flags = data.readUInt32LE(at + 8);
      const expires = data.readDoubleLE(at + 40) + SAFARI_EPOCH;
      if (expires <= now) continue;

      cookies.push({
        host: text(16),
        name: text(20),
        path: text(24),
        value: text(28),
        secure: Boolean(flags & 1),
        httpOnly: Boolean(flags & 4),
        expires,
        sameSite: 'unspecified',
      });
    }
  }

  return cookies;
}

export function cookieBelongsTo(host: string, hostname: string) {
  const cookie = host.replace(/^\./, '').toLowerCase();
  const site = hostname.replace(/^www\./, '').toLowerCase();
  const cookieDomain = getDomain(cookie, { allowPrivateDomains: true });
  const siteDomain = getDomain(site, { allowPrivateDomains: true });
  if (cookieDomain && siteDomain) return cookieDomain === siteDomain;

  // Keep local hosts and IP addresses usable without treating a public suffix as a site.
  return cookie === site || cookie.endsWith(`.${site}`);
}

async function readCookies(source: CookieSourceId): Promise<ImportedCookie[]> {
  if (source === 'safari') {
    for (const file of SAFARI_FILES) {
      if (!existsSync(file)) continue;
      try {
        return parseSafariCookies(await readFile(file));
      } catch (error) {
        if (['EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          throw new Error(
            'macOS did not let Jian read Safari cookies. Give Jian Full Disk Access in System Settings, then retry.',
          );
        }
        throw error;
      }
    }
    throw new Error('No Safari cookies were found.');
  }

  const file = await chromeCookieFile();
  if (!file) throw new Error('No Chrome cookies were found.');
  return readChromeCookies(file, await chromePassword());
}

/** Copy chosen cookies into Jian's isolated browser session; values never leave the main process. */
export async function importCookies(
  browserSession: Session,
  source: CookieSourceId,
  hostname?: string,
) {
  const allCookies = await readCookies(source);
  const selected = allCookies.filter(
    (cookie) => !hostname || cookieBelongsTo(cookie.host, hostname),
  );
  let imported = 0;

  for (const cookie of selected) {
    const host = cookie.host.replace(/^\./, '');
    try {
      await browserSession.cookies.set({
        url: `${cookie.secure ? 'https' : 'http'}://${host}${cookie.path || '/'}`,
        name: cookie.name,
        value: cookie.value,
        path: cookie.path,
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        ...(cookie.host.startsWith('.') ? { domain: cookie.host } : {}),
        ...(cookie.expires !== undefined ? { expirationDate: cookie.expires } : {}),
      });
      imported += 1;
    } catch {
      // Chromium can reject malformed or incompatible cookies individually.
    }
  }

  await browserSession.cookies.flushStore();
  return { imported, skipped: selected.length - imported };
}
