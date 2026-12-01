import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, waitFor } from 'storybook/test';
import * as api from '../../platform/artifactsApi';
import { artifact, FRAMES, mockArtifacts, sources } from '../../storybook/artifacts';
import { ArtifactPreview } from './ArtifactPreview';

const kinds = ['html', 'react', 'mermaid', 'deck', 'markdown', 'sheet', 'diagram'];
const one = (kind: string) => artifact({ id: `art-${kind}`, kind, title: kind });
const react =
  'export default function Page() { return <h1 style={{ padding: 80, fontSize: 90 }}>A component</h1>; }';

let gateways = 0;

const meta = {
  title: 'Components/Artifacts/Preview',
  component: ArtifactPreview,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: '', artifact: one('markdown') },
  decorators: [
    (Story) => (
      <div className="min-h-dvh bg-canvas p-6 text-ink">
        <div className="w-72 overflow-hidden rounded-3xl border border-glass-edge">
          <Story />
        </div>
      </div>
    ),
  ],
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `${FRAMES}/?preview-${gateways}`;
    mockArtifacts(kinds.map(one), ({ kind }) => (kind === 'react' ? react : (sources[kind] ?? '')));
  },
} satisfies Meta<typeof ArtifactPreview>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Those that have to be run are pictures, and nothing is left running for them. */
export const EachKind: Story = {
  render: ({ gatewayUrl }) => (
    <div className="grid w-72 grid-cols-1">
      {kinds.map((kind) => (
        <ArtifactPreview key={kind} gatewayUrl={gatewayUrl} artifact={one(kind)} />
      ))}
    </div>
  ),
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll('img')).toHaveLength(4), {
      timeout: 20_000,
    });
    await waitFor(() => expect(document.querySelectorAll('iframe')).toHaveLength(0));
  },
};

export const Document: Story = {
  play: async () => {
    await expect(await screen.findByText('Nothing goes out on a Friday.')).toBeInTheDocument();
  },
};

/** One that cannot be drawn has the sign of its kind. */
export const CannotBeDrawn: Story = {
  args: { artifact: one('diagram') },
  beforeEach: () => {
    mockArtifacts(kinds.map(one), 'this is no diagram');
  },
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(api.readArtifact).toHaveBeenCalled());
    await expect(canvasElement.querySelectorAll('svg')).toHaveLength(1);
  },
};

/** Nothing is read before it is about to be seen. */
export const NotSeenYet: Story = {
  decorators: [
    (Story) => (
      <div className="pt-[200dvh]">
        <Story />
      </div>
    ),
  ],
  play: async () => {
    await new Promise((done) => setTimeout(done, 300));
    await expect(mocked(api.readArtifact)).not.toHaveBeenCalled();
    window.scrollTo(0, document.documentElement.scrollHeight);
    await waitFor(() => expect(api.readArtifact).toHaveBeenCalledOnce());
  },
};
