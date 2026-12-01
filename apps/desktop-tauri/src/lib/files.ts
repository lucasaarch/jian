import type { AttachmentView, MessagePartView } from '@jian/protocol';

export const MAX_FILES = 10;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Past these a model is not sent an image, or is sent one it reads no better. */
const MAX_IMAGE_BYTES = 3_500_000;
const MAX_IMAGE_SIDE = 2000;
const THUMB_SIDE = 320;

/** A file on its way to the gateway, or there and in no message yet. */
export interface PendingFile {
  key: string;
  name: string;
  size: number;
  /** What it looks like, when it is an image. */
  thumb: string | null;
  /** Once the gateway has it. */
  sent: AttachmentView | null;
  error: string | null;
}

/** What a message has of files. */
export const filesOf = (parts: MessagePartView[]): AttachmentView[] =>
  parts.flatMap((part) => {
    if (part.type !== 'file') return [];
    const { type: _, ...file } = part;
    return [file];
  });

const units = ['bytes', 'KB', 'MB'];

export function sizeText(bytes: number): string {
  let size = bytes;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit += 1;
  }
  return `${unit > 0 && size < 10 ? size.toFixed(1) : Math.round(size)} ${units[unit]}`;
}

export const asAddress = (file: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

function drawn(image: ImageBitmap, side: number) {
  const scale = Math.min(1, side / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const encoded = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, type, 0.86);
  });

/**
 * A file as it is sent, and what it looks like. An image larger than models are sent is made
 * smaller; what cannot be drawn goes as it is.
 */
export async function prepared(file: File): Promise<{ file: File; thumb: string | null }> {
  const image = file.type.startsWith('image/')
    ? await createImageBitmap(file).catch(() => null)
    : null;
  if (!image) return { file, thumb: null };
  try {
    const thumb = drawn(image, THUMB_SIDE).toDataURL('image/png');
    const large = Math.max(image.width, image.height) > MAX_IMAGE_SIDE;
    if (file.size <= MAX_IMAGE_BYTES && !large) return { file, thumb };
    const canvas = drawn(image, MAX_IMAGE_SIDE);
    // What is see-through stays so while that is small enough.
    const types = file.type === 'image/png' ? ['image/png', 'image/jpeg'] : ['image/jpeg'];
    for (const type of types) {
      const smaller = await encoded(canvas, type);
      if (!smaller || smaller.size > MAX_IMAGE_BYTES) continue;
      const ending = type === 'image/png' ? 'png' : 'jpg';
      const name = `${file.name.replace(/\.[^.]+$/, '')}.${ending}`;
      return { file: new File([smaller], name, { type }), thumb };
    }
    return { file, thumb };
  } finally {
    image.close();
  }
}
