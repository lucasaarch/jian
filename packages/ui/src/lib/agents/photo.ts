import { decodeBot } from '../bot/descriptor';

export const photoTypes = ['image/png', 'image/jpeg', 'image/webp'];

export function agentPhoto(avatar: string | null) {
  return avatar &&
    avatar.length <= 100_000 &&
    !decodeBot(avatar) &&
    /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(avatar)
    ? avatar
    : null;
}

export interface PhotoCrop {
  image: HTMLCanvasElement;
  zoom: number;
  x: number;
  y: number;
}

function context(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not prepare this image.');
  ctx.imageSmoothingQuality = 'high';
  return ctx;
}

export async function loadPhoto(file: File): Promise<PhotoCrop> {
  if (!photoTypes.includes(file.type)) throw new Error('Choose a PNG, JPEG, or WebP image.');
  if (file.size > 20 * 1024 * 1024) throw new Error('Choose an image smaller than 20 MB.');
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => {
    throw new Error('Could not read this image. Choose another file.');
  });
  try {
    // Drop camera metadata and release the full-resolution image before editing.
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const image = document.createElement('canvas');
    image.width = Math.max(1, Math.round(bitmap.width * scale));
    image.height = Math.max(1, Math.round(bitmap.height * scale));
    context(image).drawImage(bitmap, 0, 0, image.width, image.height);
    return { image, zoom: 1, x: image.width / 2, y: image.height / 2 };
  } finally {
    bitmap.close();
  }
}

function cropSize({ image, zoom }: PhotoCrop) {
  return Math.min(image.width, image.height) / zoom;
}

// Drag distances are fractions of the displayed circle, independent of display scale.
export function movePhoto(crop: PhotoCrop, dx: number, dy: number): PhotoCrop {
  const side = cropSize(crop);
  const half = side / 2;
  return {
    ...crop,
    x: Math.max(half, Math.min(crop.image.width - half, crop.x - dx * side)),
    y: Math.max(half, Math.min(crop.image.height - half, crop.y - dy * side)),
  };
}

export function drawPhoto(canvas: HTMLCanvasElement, crop: PhotoCrop) {
  const side = cropSize(crop);
  const ctx = context(canvas);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(
    crop.image,
    crop.x - side / 2,
    crop.y - side / 2,
    side,
    side,
    0,
    0,
    canvas.width,
    canvas.height,
  );
}

export function encodePhoto(crop: PhotoCrop) {
  const canvas = document.createElement('canvas');
  // The whole data URL must fit the gateway's 100,000-byte avatar field.
  for (const size of [320, 256, 192]) {
    canvas.width = canvas.height = size;
    drawPhoto(canvas, crop);
    for (const quality of [0.9, 0.75, 0.55]) {
      const data = canvas.toDataURL('image/webp', quality);
      if (agentPhoto(data)) return data;
    }
  }
  throw new Error('Could not reduce the photo size. Choose another image.');
}
