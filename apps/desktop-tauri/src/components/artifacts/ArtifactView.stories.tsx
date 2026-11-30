import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { openLink } from '../../platform/openExternalUrl';
import { FRAMES } from '../../storybook/artifacts';
import { ArtifactView } from './ArtifactView';

const meta = {
  title: 'Components/Artifacts/View',
  component: ArtifactView,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: FRAMES, kind: 'markdown', title: 'Launch plan', source: '' },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <ArtifactView {...args} />
    </div>
  ),
  beforeEach: () => {
    mocked(openLink).mockResolvedValue();
  },
} satisfies Meta<typeof ArtifactView>;

export default meta;
type Story = StoryObj<typeof meta>;

/** What a sealed page says went wrong is shown, so one that says it is done is one that ran. */
const says = async (what: string | RegExp) =>
  waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(what), { timeout: 15_000 });

export const Page: Story = {
  args: {
    kind: 'html',
    source: `<!doctype html><style>body{font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0;
      background:linear-gradient(135deg,#0b1020,#1c2b5a);color:#fff}h1{font-size:48px;margin:0}</style>
      <main><h1>Jian</h1><p>Your own agents, on your own machine.</p><a href="https://usejian.app">Read more</a></main>`,
  },
  play: async () => {
    const drawn = await screen.findByTitle('Launch plan');
    // Not seen before it is drawn: until then it is the browser's own white.
    await waitFor(() => expect(drawn).toBeVisible(), { timeout: 5000 });
  },
};

/** Nothing opens but what the person says yes to, and only an address of the web is asked about. */
export const AsksBeforeALink: Story = {
  args: {
    kind: 'html',
    source: `<a id="bad" href="javascript:alert(1)">A</a><a id="good" href="https://example.com/read">B</a><script>
      setTimeout(() => { for (const id of ['bad', 'good', 'good']) document.getElementById(id).click(); }, 100);</script>`,
  },
  play: async () => {
    await expect(await screen.findByText('https://example.com/read')).toBeInTheDocument();
    await expect(openLink).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await expect(openLink).toHaveBeenCalledWith('https://example.com/read');
    await expect(openLink).toHaveBeenCalledOnce();
  },
};

export const ComponentThatRuns: Story = {
  args: {
    kind: 'react',
    source: `import { useEffect, useRef, useState } from 'react';
export const tweaks = { name: { type: 'text', default: 'Ana' }, size: 18 };
interface Props { name: string; size: number }
export default function Hello({ name, size }: Props) {
  const [count, setCount] = useState<number>(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { setCount(2); }, []);
  useEffect(() => {
    if (count === 2) parent.postMessage({ failed: 'drew: ' + box.current!.textContent }, '*');
  }, [count]);
  return <div ref={box} style={{ padding: 32, fontSize: size }}>Hello, {name}. {'</script>'} {count}</div>;
}`,
  },
  play: async () => says('drew: Hello, Ana. </script> 2'),
};

export const ComponentThatFails: Story = {
  args: {
    kind: 'react',
    source: `export default function Broken() { throw new Error('There is no price.'); }`,
  },
  play: async () => says('There is no price.'),
};

export const ComponentThatImports: Story = {
  args: {
    kind: 'react',
    source: `import { motion } from 'framer-motion';\nexport default () => <motion.div />;`,
  },
  play: async () => says('a component imports only react'),
};

export const ComponentThatDoesNotCompile: Story = {
  args: { kind: 'react', source: 'export default () => <div>' },
  play: async () => says(/.+/),
};

export const Diagram: Story = {
  args: {
    kind: 'mermaid',
    source: 'graph TD\n  A[Message] --> B{Asked?}\n  B -->|yes| C[Answer]\n  B -->|no| D[Wait]',
  },
  play: async () => {
    const drawn = await screen.findByTitle('Launch plan', {}, { timeout: 10_000 });
    await waitFor(() => expect(drawn).toBeVisible(), { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await expect(screen.queryByRole('alert')).toBeNull();
  },
};

export const DiagramThatFails: Story = {
  args: { kind: 'mermaid', source: 'graph TD\n  A[[[ -->' },
  play: async () => says(/.+/),
};

export const Document: Story = {
  args: { source: '# Launch plan\n\nWhat is **left**:\n\n- the page\n- the post' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText('left').tagName).toBe('STRONG');
  },
};

export const Slides: Story = {
  args: {
    kind: 'deck',
    source: JSON.stringify({
      slides: [
        '<section style="height:100%;display:grid;place-items:center;background:#10131f;color:#fff"><h1 style="font-size:96px">One</h1></section>',
        '<section style="height:100%;display:grid;place-items:center"><h1 style="font-size:96px">Two</h1></section>',
      ],
    }),
  },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('status')).toHaveTextContent('1 of 2');
    await expect(canvas.getByRole('button', { name: 'Previous slide' })).toBeDisabled();
    await userEvent.click(canvas.getByRole('button', { name: 'Next slide' }));
    await expect(canvas.getByRole('status')).toHaveTextContent('2 of 2');
    await userEvent.keyboard('{ArrowLeft}');
    await expect(canvas.getByRole('status')).toHaveTextContent('1 of 2');
  },
};

export const SlidesThatCannotBeRead: Story = {
  args: { kind: 'deck', source: '{"slides":[1]}' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/cannot be read/)).toBeVisible();
  },
};

export const OfAnotherKind: Story = {
  args: { kind: 'hologram', source: '?' },
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/cannot draw it/)).toBeVisible();
  },
};
