import { botColors, botDescriptor, botInk, type InlineMedia } from '@jian/contracts';
import sharp from 'sharp';

type Color = keyof typeof botColors;

/** The PNG in a bot profile is a compatibility thumbnail. Its metadata holds the actual color. */
export function channelBotColor(avatar: string): Color | null {
  const descriptor = botDescriptor(avatar);
  if (!descriptor?.startsWith('bot:')) return null;
  const color = new URLSearchParams(descriptor.slice(4)).get('color');
  return color && Object.hasOwn(botColors, color) ? (color as Color) : 'pearl';
}

/** Channels apply their own circular crop. Fill every pixel and use the resting orb's eyes. */
export async function pictureOf(
  avatar: string,
  color = channelBotColor(avatar),
): Promise<InlineMedia> {
  if (color) {
    const face = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1000 1000">
      <rect width="1000" height="1000" fill="${botColors[color]}"/>
      <g fill="${botInk(color)}">
        <rect x="329" y="342" width="102" height="236" rx="51"/>
        <rect x="569" y="342" width="102" height="236" rx="51"/>
      </g>
    </svg>`;
    const png = await sharp(Buffer.from(face)).png().toBuffer();
    return { mimeType: 'image/png', data: png.toString('base64') };
  }

  const match = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(avatar);
  if (!match?.[1] || !match[2]) throw new Error('The profile picture is not an inline image');
  return { mimeType: match[1] as InlineMedia['mimeType'], data: match[2] };
}

export async function asJpeg(picture: InlineMedia, size = 640): Promise<Buffer> {
  return sharp(Buffer.from(picture.data, 'base64'))
    .resize(size, size, { fit: 'cover' })
    .flatten({ background: botColors.pearl })
    .jpeg({ quality: 96, chromaSubsampling: '4:4:4' })
    .toBuffer();
}
