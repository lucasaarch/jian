import type { Session } from 'electron';
import { webAddress } from './address';

const MAX_ICON_BYTES = 32 * 1024;
const MAX_ENCODED_BYTES = Math.ceil(MAX_ICON_BYTES / 3) * 4;
const IMAGE_TYPES = new Set([
  'image/avif',
  'image/gif',
  'image/ico',
  'image/jpeg',
  'image/png',
  'image/svg+xml',
  'image/vnd.microsoft.icon',
  'image/webp',
  'image/x-icon',
]);
const TYPES_BY_EXTENSION = new Map([
  ['ico', 'image/x-icon'],
  ['png', 'image/png'],
  ['svg', 'image/svg+xml'],
  ['webp', 'image/webp'],
]);

export function faviconData(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > MAX_ENCODED_BYTES + 64) return;
  const match = /^data:(image\/[a-z.+-]+);base64,([a-z\d+/]+={0,2})$/i.exec(value);
  if (
    match?.[1] &&
    match[2] &&
    match[2].length <= MAX_ENCODED_BYTES &&
    IMAGE_TYPES.has(match[1].toLowerCase())
  )
    return value;
}

async function readImage(response: Response, url: string): Promise<string | undefined> {
  const header = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const extension = URL.parse(url)?.pathname.split('.').at(-1)?.toLowerCase();
  const type =
    !header || header === 'application/octet-stream'
      ? TYPES_BY_EXTENSION.get(extension ?? '')
      : header;
  const reader = response.body?.getReader();
  if (!reader) return;
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    if (
      !response.ok ||
      !type ||
      !IMAGE_TYPES.has(type) ||
      Number(response.headers.get('content-length')) > MAX_ICON_BYTES
    )
      return;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_ICON_BYTES) return;
      chunks.push(value);
    }
    return length > 0
      ? `data:${type};base64,${Buffer.concat(chunks, length).toString('base64')}`
      : undefined;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Resolve Chromium's candidates within the tab's session. The Jian renderer gets image data only. */
export async function loadFavicon(
  session: Pick<Session, 'fetch'>,
  candidates: string[],
  signal: AbortSignal,
): Promise<string | undefined> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
  for (const candidate of candidates.slice(0, 4)) {
    if (deadline.aborted) return;
    const embedded = faviconData(candidate);
    if (embedded) return embedded;
    const address = candidate.length <= 4096 ? webAddress(candidate) : undefined;
    if (!address) continue;
    try {
      const response = await session.fetch(address, {
        credentials: 'omit',
        redirect: 'error',
        signal: deadline,
      });
      const image = await readImage(response, address);
      if (image) return image;
    } catch {
      // Some pages advertise several formats. Try the next candidate, then use the fallback icon.
    }
  }
}
