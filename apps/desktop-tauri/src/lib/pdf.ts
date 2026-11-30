/** One page of a file: a picture of it, as a JPEG, and how large it is on the paper, in pixels. */
export interface PdfPage {
  jpeg: Uint8Array<ArrayBuffer>;
  width: number;
  height: number;
}

/** A pixel of a screen, in points of paper; and the tallest a page may be. */
const POINT = 0.75;
const MAX_POINTS = 14_400;

/** How many pixels a JPEG is, as it says itself. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  for (let at = 2; at + 8 < bytes.length; ) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1] ?? 0;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return {
        height: ((bytes[at + 5] ?? 0) << 8) | (bytes[at + 6] ?? 0),
        width: ((bytes[at + 7] ?? 0) << 8) | (bytes[at + 8] ?? 0),
      };
    at += 2 + (((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0));
  }
  return null;
}

/** A PDF of pictures, each its own page. */
export function pdfOf(pages: PdfPage[]): Blob {
  const parts: (string | Uint8Array<ArrayBuffer>)[] = [];
  const places: number[] = [];
  let length = 0;
  const put = (part: string | Uint8Array<ArrayBuffer>) => {
    parts.push(part);
    length += part.length;
  };
  const object = (id: number, ...written: (string | Uint8Array<ArrayBuffer>)[]) => {
    places[id] = length;
    put(`${id} 0 obj\n`);
    written.forEach(put);
    put('\nendobj\n');
  };
  put('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, at) => `${3 + at * 3} 0 R`).join(' ');
  object(2, `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`);
  pages.forEach(({ jpeg, width, height }, at) => {
    const id = 3 + at * 3;
    const by = Math.min(POINT, MAX_POINTS / width, MAX_POINTS / height);
    const [wide, tall] = [(width * by).toFixed(2), (height * by).toFixed(2)];
    const size = jpegSize(jpeg) ?? { width, height };
    const drawn = `q ${wide} 0 0 ${tall} 0 0 cm /P Do Q`;
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wide} ${tall}] /Contents ${id + 1} 0 R /Resources << /XObject << /P ${id + 2} 0 R >> >> >>`,
    );
    object(id + 1, `<< /Length ${drawn.length} >>\nstream\n${drawn}\nendstream`);
    object(
      id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${size.width} /Height ${size.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      jpeg,
      '\nendstream',
    );
  });
  const table = length;
  const count = 3 + pages.length * 3;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id += 1) put(`${String(places[id]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
