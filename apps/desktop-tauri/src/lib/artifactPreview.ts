import { documentOf, SLIDE, slidePage, slidesOf, type Theme } from './artifactDocument';
import { capture } from './capture';

/** The window a page is looked at through, of which a preview is the first screen. */
const WINDOW = { width: 1280, height: 800 };
/** A chart is as large as it is: through a smaller window, more of it is seen. */
const CHART = { width: 560, height: 350 };
const AT_ONCE = 2;

let running = 0;
const waiting: (() => void)[] = [];

/** A few at a time: each is a page that is loaded, run and drawn. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

const asAddress = (bytes: Uint8Array<ArrayBuffer>) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes], { type: 'image/jpeg' }));
  });

/** The kinds that have to be run to be seen, and so are seen as a picture. */
export const isPictured = (kind: string) =>
  kind === 'html' || kind === 'react' || kind === 'mermaid' || kind === 'deck';

/** A picture of the first screen of an artifact, as an address an image can have. */
export const previewOf = (
  gatewayUrl: string,
  kind: string,
  source: string,
  theme: Theme,
): Promise<string> =>
  inTurn(async () => {
    const pose = { type: 'image/jpeg', scale: 0.5, theme } as const;
    if (kind === 'deck') {
      const [slide = ''] = slidesOf(source) ?? [];
      const page = slidePage(slide);
      const [shot] = await capture(gatewayUrl, { ...pose, page, ...SLIDE, only: SLIDE.height });
      if (!shot) throw new Error('It could not be drawn.');
      return asAddress(shot.bytes);
    }
    const page = await documentOf(kind as 'html' | 'react' | 'mermaid', source, theme);
    const seen = kind === 'mermaid' ? CHART : WINDOW;
    const scale = 640 / seen.width;
    const [shot] = await capture(gatewayUrl, { ...pose, scale, page, ...seen, only: seen.height });
    if (!shot) throw new Error('It could not be drawn.');
    return asAddress(shot.bytes);
  });
