import { framePage } from '../platform/artifactsApi';
import type { Theme } from './artifactDocument';

/** A picture of a page, or of a part of it, and how large that was. */
export interface Shot {
  bytes: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

export interface Pose {
  /** The page, and how wide and tall the window it is looked at through is. */
  page: string;
  width: number;
  height: number;
  theme?: Theme;
  type: 'image/png' | 'image/jpeg';
  /** How many pixels of it one of the page's is. */
  scale?: number;
  /** Cut into pages this tall; all of it in one when there is none. */
  pageHeight?: number;
  /** Only this much of it, however tall it is. */
  only?: number;
}

const WAIT_MS = 30_000;
/** A picture larger than this is nothing to hold in memory. */
const MAX_BYTES = 60 * 1024 * 1024;

/** The bytes of a picture, where it is one: what a page says of itself is only ever a claim. */
function bytesOf(claim: unknown, type: string): Uint8Array<ArrayBuffer> | null {
  const start = `data:${type};base64,`;
  if (typeof claim !== 'string' || !claim.startsWith(start)) return null;
  if (claim.length > (MAX_BYTES * 4) / 3) return null;
  try {
    const bytes = Uint8Array.from(atob(claim.slice(start.length)), (char) => char.charCodeAt(0));
    const signs = type === 'image/png' ? [0x89, 0x50, 0x4e, 0x47] : [0xff, 0xd8, 0xff];
    return signs.every((sign, at) => bytes[at] === sign) ? bytes : null;
  } catch {
    return null;
  }
}

const sane = (size: unknown): size is number =>
  typeof size === 'number' && size >= 1 && size <= 40_000;

/** What a sealed page says are its pictures. Null when that is not what it said. */
export function shotsOf(said: unknown, type: string): Shot[] | null {
  if (!Array.isArray(said) || said.length === 0 || said.length > 200) return null;
  const shots = said.flatMap((one): Shot[] => {
    const { image, width, height } = Object(one);
    const bytes = bytesOf(image, type);
    return bytes && sane(width) && sane(height) ? [{ bytes, width, height }] : [];
  });
  return shots.length === said.length ? shots : null;
}

/** Pictures of a page, drawn out of sight in a page that is sealed as any other. */
export function capture(gatewayUrl: string, pose: Pose): Promise<Shot[]> {
  const { page, width, height, theme = 'light', type, pageHeight, only, scale = 2 } = pose;
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.title = 'Picture';
    frame.ariaHidden = 'true';
    // Nothing in it takes the keys from where they are.
    frame.inert = true;
    // On the screen and not seen: one that is off it is not drawn.
    frame.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;height:${height}px;border:0;opacity:0;z-index:-1;pointer-events:none`;
    frame.style.colorScheme = theme;
    const end = (done: () => void) => {
      window.clearTimeout(timer);
      window.removeEventListener('message', hear);
      frame.remove();
      done();
    };
    const fail = (why: string) => end(() => reject(new Error(why)));
    const timer = window.setTimeout(() => fail('It took too long to draw.'), WAIT_MS);
    let asked = false;
    const hear = ({ source, data }: MessageEvent) => {
      if (source !== frame.contentWindow) return;
      const send = (what: unknown) => frame.contentWindow?.postMessage(what, '*');
      if (data?.ready === true) send({ draw: page, theme });
      else if (data?.said?.drawn === true && !asked) {
        asked = true;
        send({ picture: { scale, type, pageHeight: pageHeight ?? 0, height: only ?? 0 } });
      } else if (asked && data?.said?.pages) {
        const shots = shotsOf(data.said.pages, type);
        if (shots) end(() => resolve(shots));
        else fail('It could not be drawn.');
      } else if (asked && typeof data?.said?.unpictured === 'string')
        fail('It could not be drawn.');
    };
    window.addEventListener('message', hear);
    frame.src = framePage(gatewayUrl);
    document.body.append(frame);
  });
}
