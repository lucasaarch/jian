import { exportArtifact } from '../platform/artifactsApi';
import {
  documentOf,
  drawingPage,
  PAPER,
  paperOf,
  SLIDE,
  slidePage,
  slidesOf,
} from './artifactDocument';
import { type ArtifactKind, kindOf } from './artifacts';
import { capture, type Shot } from './capture';
import { drawingOf } from './diagram';
import { pdfOf } from './pdf';

export interface ArtifactFile {
  /** The ending it has. */
  type: string;
  label: string;
}

const file = (type: string, label: string): ArtifactFile => ({ type, label });
const PDF = file('pdf', 'PDF');
const PNG = file('png', 'PNG image');

/** The files each kind can be kept as, the one a person wants most first. */
const files: Record<ArtifactKind, ArtifactFile[]> = {
  html: [PDF, PNG, file('html', 'HTML page')],
  react: [PDF, PNG, file('tsx', 'Source, .tsx')],
  markdown: [PDF, file('docx', 'Word document'), file('md', 'Markdown')],
  mermaid: [PNG, PDF, file('mmd', 'Source, .mmd')],
  deck: [file('pptx', 'PowerPoint'), PDF, PNG],
  sheet: [file('xlsx', 'Excel'), file('csv', 'CSV')],
  diagram: [PNG, PDF, file('json', 'Source, .json')],
};

export const filesOf = (kind: string): ArtifactFile[] => {
  const known = kindOf({ kind });
  return known ? files[known] : [];
};

/** The window a page is looked at through, where its own size says nothing. */
const WINDOW = { width: 1280, height: 800 };

async function shots(
  gatewayUrl: string,
  kind: ArtifactKind,
  source: string,
  type: 'image/png' | 'image/jpeg',
): Promise<Shot[]> {
  switch (kind) {
    case 'html':
    case 'react':
    case 'mermaid': {
      const page = await documentOf(kind, source, 'light');
      return capture(gatewayUrl, { page, type, ...WINDOW });
    }
    case 'markdown':
      return capture(gatewayUrl, {
        page: await paperOf(source),
        type,
        ...PAPER,
        pageHeight: type === 'image/jpeg' ? PAPER.height : undefined,
      });
    case 'diagram': {
      const drawing = drawingOf(source);
      if (!drawing) throw new Error('This drawing cannot be read.');
      const width = Math.min(Math.max(Math.round(drawing.width) + 144, 320), 3000);
      const height = Math.max(
        Math.round(((drawing.height + 144) * width) / (drawing.width + 144)),
        1,
      );
      return capture(gatewayUrl, { page: drawingPage(drawing), type, width, height, only: height });
    }
    case 'deck': {
      const slides = slidesOf(source);
      if (!slides || slides.length === 0) throw new Error('These slides cannot be read.');
      const all: Shot[] = [];
      // One after another: each is a page to draw, and a deck may have a hundred.
      for (const slide of type === 'image/png' ? slides.slice(0, 1) : slides)
        all.push(
          ...(await capture(gatewayUrl, {
            page: slidePage(slide),
            type,
            ...SLIDE,
            only: SLIDE.height,
          })),
        );
      return all;
    }
    case 'sheet':
      throw new Error('A sheet is kept as Excel or CSV.');
  }
}

/** One version of an artifact, as a file. */
export async function artifactFile(
  gatewayUrl: string,
  artifact: { id: string; kind: string },
  version: { version: number; content: string },
  type: string,
): Promise<Blob> {
  const kind = kindOf(artifact);
  if (!kind) throw new Error('This version of Jian cannot draw it.');
  if (type === 'pdf') {
    const pages = await shots(gatewayUrl, kind, version.content, 'image/jpeg');
    return pdfOf(pages.map(({ bytes, width, height }) => ({ jpeg: bytes, width, height })));
  }
  if (type === 'png') {
    const [first] = await shots(gatewayUrl, kind, version.content, 'image/png');
    if (!first) throw new Error('It could not be drawn.');
    return new Blob([first.bytes], { type: 'image/png' });
  }
  return exportArtifact(gatewayUrl, artifact.id, version.version, type);
}
