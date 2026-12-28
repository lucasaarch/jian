/** A bot's own colours. They are the character's, the same in both themes. */
export const botColors = {
  pearl: '#f6f6fa',
  violet: '#8840ff',
  sky: '#009dff',
  mint: '#00e3b0',
  lime: '#a1ed00',
  lemon: '#ffda00',
  tangerine: '#ff7900',
  coral: '#ff5036',
  rose: '#ff2998',
  graphite: '#454a5c',
  red: '#ff163b',
  brown: '#b55a20',
  green: '#16d340',
};

/** What the face is drawn in: black, and white on the one skin too dark for it. */
export const botInk = (color: keyof typeof botColors) =>
  color === 'graphite' ? '#ffffff' : '#0c0c10';

const prefix = 'data:image/png;base64,';
// Existing Gateways validate avatars as images. Store the descriptor in a PNG text chunk,
// so the installed build can still read the same profile and show a static fallback.
const fallback =
  'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAAxUlEQVR4nO3PwQ3CMBBE0VQU0QD994HogAJAHHIJSoy9szPraEbybWX9tyye50H3eL7eZ0/d97NWcFlQNFwKQcfTEFnhFAgrPgXBjociVPEwxNQAdXwIoY4OI9TBIYA6NoxQh0oA6+2ecksBfIO2h7wdAkTiW2E9t8MIAwwwoO/DfRjylgbYwjJuaQDWawIqI/6KN8AAAKAioiv+EoBKiKH4KohQ/CUASgQkXoWAxrMRKfEMSHp4JoIaj4TIwo82XbDnTb4PE0/RxBWBkPUAAAAASUVORK5CYII=';
const firstChunk = 33;
const keyword = 'JianBot\0';

export function botDescriptor(avatar: string): string | null {
  if (!avatar.startsWith(prefix) || avatar.length % 4 !== prefix.length % 4) return null;
  // The descriptor is the first chunk after the mandatory image header.
  const bytes = atob(avatar.slice(prefix.length, prefix.length + 400));
  const offset = firstChunk;
  if (bytes.slice(offset + 4, offset + 8) !== 'tEXt') return null;
  const size = bytes.charCodeAt(offset + 2) * 256 + bytes.charCodeAt(offset + 3);
  if (size > 256 || offset + 12 + size > bytes.length) return null;
  const text = bytes.slice(offset + 8, offset + 8 + size);
  return text.startsWith(keyword) ? text.slice(keyword.length) : null;
}

export function embedBotDescriptor(descriptor: string): string {
  const text = keyword + descriptor;
  const chunk = `tEXt${text}`;
  let crc = 0xffffffff;
  for (const character of chunk) {
    crc ^= character.charCodeAt(0);
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const word = (value: number) =>
    String.fromCharCode(value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
  const image = atob(fallback);
  return (
    prefix +
    btoa(
      image.slice(0, firstChunk) + word(text.length) + chunk + word(~crc) + image.slice(firstChunk),
    )
  );
}
