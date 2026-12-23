import { GatewayError } from '../core/errors.js';

const PAGE_BATCH = 6;
const TEXT_LIMIT = 12_000;

/** The source stays in the conversation. Only selected pages enter a model request. */
export async function pdfText(data: string, page = 1, offset = 0, preview = false) {
  const { getDocumentProxy, extractText } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(data, 'base64')), {
    maxImageSize: 16_777_216,
  });
  try {
    const totalPages = pdf.numPages;
    if (page > totalPages) throw new GatewayError(400, 'PDF page out of range');
    const bookmarks = preview
      ? (await pdf.getOutline().catch(() => null))?.slice(0, 16)
      : undefined;
    const outline = bookmarks?.length
      ? await Promise.all(
          bookmarks.map(async ({ title, dest }) => {
            const target =
              typeof dest === 'string' ? await pdf.getDestination(dest).catch(() => null) : dest;
            const ref = target?.[0];
            const index =
              typeof ref === 'number'
                ? ref
                : ref
                  ? await pdf.getPageIndex(ref).catch(() => null)
                  : null;
            return { title: title.slice(0, 80), ...(index !== null ? { page: index + 1 } : {}) };
          }),
        )
      : undefined;
    const pages = Array.from(
      { length: Math.min(PAGE_BATCH, totalPages - page + 1) },
      (_, index) => page + index,
    );
    const { text } = await extractText(pdf, { pages, mergePages: false });
    const limit = preview ? 2400 : TEXT_LIMIT;
    const sections = [];
    for (const [index, body] of text.entries()) {
      const start = index === 0 ? offset : 0;
      if (start > body.length) throw new GatewayError(400, 'PDF page offset out of range');
      const available = limit - sections.reduce((size, section) => size + section.text.length, 0);
      if (available <= 0)
        return { totalPages, outline, sections, next: { page: page + index, offset: 0 } };
      const excerpt = body.slice(start, start + available);
      sections.push({
        page: page + index,
        text: excerpt,
        ...(!body.trim() ? { needsVisualRead: true } : {}),
      });
      if (start + excerpt.length < body.length) {
        return {
          totalPages,
          outline,
          sections,
          next: { page: page + index, offset: start + excerpt.length },
        };
      }
    }
    return {
      totalPages,
      outline,
      sections,
      next: page + pages.length <= totalPages ? { page: page + pages.length, offset: 0 } : null,
    };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** One page even for scanned documents; never substitute the entire file on a parsing error. */
export async function pdfPage(data: string, page: number) {
  const { PDFDocument } = await import('pdf-lib');
  const source = await PDFDocument.load(data);
  if (page > source.getPageCount()) throw new GatewayError(400, 'PDF page out of range');
  const target = await PDFDocument.create({ updateMetadata: false });
  const [copy] = await target.copyPages(source, [page - 1]);
  if (!copy) throw new GatewayError(400, 'PDF page unavailable');
  target.addPage(copy);
  return target.saveAsBase64();
}
