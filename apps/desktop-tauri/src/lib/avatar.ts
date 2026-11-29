const SIZE = 256;
const LIMIT = 100_000;
const QUALITIES = [0.82, 0.6, 0.4];

export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export async function encodeAvatar(file: File): Promise<string> {
  if (!AVATAR_TYPES.includes(file.type)) {
    throw new Error('Choose a PNG, JPEG, or WebP picture.');
  }

  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const context = canvas.getContext('2d');

    if (!context) throw new Error('This browser could not process the image.');

    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      SIZE,
      SIZE,
    );

    for (const quality of QUALITIES) {
      const avatar = canvas.toDataURL('image/jpeg', quality);
      if (avatar.length <= LIMIT) return avatar;
    }
  } finally {
    bitmap.close();
  }

  throw new Error('This image could not be made small enough. Try another one.');
}
