import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { artifactFile, filesOf } from '../../lib/artifactFiles';
import { capture, shotsOf } from '../../lib/capture';
import { jpegSize } from '../../lib/pdf';
import { fileName, saveFile } from '../../platform/saveFile';
import { artifact, detail, FRAMES } from '../../storybook/artifacts';
import { DownloadMenu } from './DownloadMenu';

const page = `<!doctype html><style>:root{--bg:rgb(10,20,200)}body{margin:0;background:var(--bg);color:#fff;font:20px system-ui}
  .hero{height:100vh}.late{opacity:0;animation:in 1s 2s forwards}@keyframes in{to{opacity:1}}
  .end{height:40px;background:rgb(200,10,20)}</style><div class="hero">Hello &amp; welcome</div>
  <div class="late" style="height:40px;background:rgb(20,200,10)"></div><canvas width="40" height="40"></canvas>
  <div class="end"></div><script>const p = document.querySelector('canvas').getContext('2d');
  p.fillStyle = 'rgb(240,230,10)'; p.fillRect(0, 0, 40, 40);</script>`;

const meta = {
  title: 'Components/Artifacts/Download',
  component: DownloadMenu,
  args: {
    gatewayUrl: FRAMES,
    detail: detail(artifact({ kind: 'html', title: 'Landing: page' }), 1, page),
  },
  decorators: [
    (Story) => (
      <div className="flex h-56 w-72 justify-end p-6">
        <Story />
      </div>
    ),
  ],
  beforeEach: () => {
    mocked(saveFile).mockImplementation(async (name) => name);
  },
} satisfies Meta<typeof DownloadMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

/** What is in a picture, at places of it as it was drawn. */
async function colors(blob: Blob, places: [number, number][], width = 1280) {
  const image = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(image.width, image.height);
  const pen = canvas.getContext('2d');
  pen?.drawImage(image, 0, 0);
  const by = image.width / width;
  return {
    height: image.height / by,
    at: places.map(([x, y]) =>
      [...(pen?.getImageData(x * by, y * by, 1, 1).data ?? [])].slice(0, 3),
    ),
  };
}

/** Looked at through a window it knows nothing of, and all of it, as it comes to rest. */
export const Picture: Story = {
  play: async () => {
    const made = await artifactFile(
      FRAMES,
      { id: 'art-1', kind: 'html' },
      { version: 1, content: page },
      'png',
    );
    const { height, at } = await colors(made, [
      [1200, 700],
      [600, 820],
      [20, 860],
    ]);
    // A window tall, and what comes after it: in the picture the window did not become the page.
    await expect(height).toBeGreaterThan(915);
    await expect(height).toBeLessThan(940);
    await expect(at[0]).toEqual([10, 20, 200]);
    await expect(at[1]).toEqual([20, 200, 10]);
    await expect(at[2]).toEqual([240, 230, 10]);
  },
};
const text = async (blob: Blob) =>
  new TextDecoder('latin1').decode(new Uint8Array(await blob.arrayBuffer()));

/** A document is sheets of paper, slides are each a page, and a page of the web is one. */
export const Papers: Story = {
  play: async () => {
    const pdf = async (kind: string, content: string) =>
      text(await artifactFile(FRAMES, { id: 'a', kind }, { version: 1, content }, 'pdf'));
    const long = await pdf(
      'markdown',
      Array.from({ length: 60 }, (_, at) => `## Part ${at}\n\nSome words.`).join('\n\n'),
    );
    await expect(long.startsWith('%PDF-1.4')).toBe(true);
    const sheets = long.match(/\/MediaBox \[0 0 595\.50 842\.25\]/g) ?? [];
    await expect(sheets.length).toBeGreaterThan(2);
    await expect(long).toContain(`/Count ${sheets.length} `);
    // Where each object is, as the table at its end says: what opens it reads that first.
    const table = /xref\n0 \d+\n([\s\S]*?)trailer/.exec(long)?.[1]?.trim().split('\n') ?? [];
    for (const [id, row] of table.entries())
      if (id > 0)
        await expect(long.slice(Number(row.slice(0, 10))).startsWith(`${id} 0 obj`)).toBe(true);
    const slides = await pdf('deck', JSON.stringify({ slides: ['<h1>One</h1>', '<h1>Two</h1>'] }));
    await expect(slides).toContain('/Count 2 ');
    await expect(slides.match(/\/MediaBox \[0 0 960\.00 540\.00\]/g)).toHaveLength(2);
    const drawing = JSON.stringify({
      nodes: [{ id: 'a' }, { id: 'b' }],
      edges: [{ from: 'a', to: 'b' }],
    });
    await expect(await pdf('diagram', drawing)).toContain('/Count 1 ');
    const chart = await pdf('mermaid', 'graph TD\n A --> B');
    await expect(chart).toContain('/Count 1 ');
    await expect(await pdf('react', 'export default () => <h1>Hello</h1>')).toContain('/Count 1 ');
  },
};

/** What a page says are its pictures is kept only where that is what they are. */
export const OnlyPictures: Story = {
  play: async () => {
    const [shot] = await capture(FRAMES, {
      page: '<!doctype html>',
      width: 10,
      height: 10,
      type: 'image/png',
    }).catch(() => []);
    await expect(shot).toBeUndefined();
    const png = `data:image/png;base64,${btoa('\x89PNG\r\n')}`;
    const said = (image: unknown, width: unknown = 10) => [{ image, width, height: 10 }];
    await expect(shotsOf(said(png), 'image/png')).toHaveLength(1);
    for (const none of [
      null,
      [],
      'x',
      said('data:text/html;base64,PGI+'),
      said(`data:image/png;base64,${btoa('<b>')}`),
      said('data:image/png;base64,%%%'),
      said(png, 1e9),
      said(png, '10'),
      [...said(png), null],
    ])
      await expect(shotsOf(none, 'image/png')).toBeNull();
    await expect(shotsOf(said(png), 'image/jpeg')).toBeNull();
    await expect(jpegSize(new Uint8Array([1, 2, 3]))).toBeNull();
  },
  beforeEach: () => {
    // A page that has nothing of ours in it says nothing, and is not waited for.
    const real = window.setTimeout;
    window.setTimeout = ((run: () => void, ms?: number) =>
      real(run, ms === 30_000 ? 1500 : ms)) as typeof window.setTimeout;
    return () => {
      window.setTimeout = real;
    };
  },
};

export const Chooses: Story = {
  render: function Menu(args) {
    const [shown] = useState(args.detail);
    return <DownloadMenu {...args} detail={shown} />;
  },
  play: async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Download Landing: page' }));
    const items = await screen.findAllByRole('menuitem');
    await expect(items.map((item) => item.textContent)).toEqual(['PDF', 'PNG image', 'HTML page']);
    await userEvent.click(screen.getByRole('menuitem', { name: 'PNG image' }));
    await waitFor(
      () => expect(saveFile).toHaveBeenCalledWith('Landing page.png', expect.any(Blob)),
      { timeout: 10_000 },
    );
    await expect(await screen.findByText('Saved to your downloads')).toBeInTheDocument();
    await expect(filesOf('hologram')).toEqual([]);
    await expect(fileName('../a/b: "c"', 'md')).toBe('a b c.md');
    await expect(fileName('???', 'md')).toBe('artifact.md');
  },
};
