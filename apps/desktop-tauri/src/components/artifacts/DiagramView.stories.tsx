import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { drawingOf, NODE } from '../../lib/diagram';
import { DiagramView } from './DiagramView';

const source = JSON.stringify({
  nodes: [
    { id: 'panel', label: 'Panel' },
    { id: 'gateway', label: 'Gateway' },
    { id: 'store', label: 'Postgres' },
    { id: 'model', label: 'The model the agent answers with' },
    { id: 'machine', label: 'Machine' },
  ],
  edges: [
    { from: 'panel', to: 'gateway', label: 'asks' },
    { from: 'gateway', to: 'store' },
    { from: 'gateway', to: 'model', label: 'streams' },
    { from: 'gateway', to: 'machine', label: 'runs' },
    { from: 'machine', to: 'gateway', label: 'answers' },
  ],
});

const drawn = (text: string) => {
  const drawing = drawingOf(text);
  if (!drawing) throw new Error('It is no drawing.');
  return drawing;
};

const meta = {
  title: 'Components/Artifacts/Drawing',
  component: DiagramView,
  parameters: { layout: 'fullscreen' },
  args: { title: 'How it fits', drawing: drawn(source) },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <DiagramView {...args} />
    </div>
  ),
} satisfies Meta<typeof DiagramView>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Drawn: Story = {
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('img', { name: 'How it fits' })).toBeVisible();
    await expect(canvas.getByText('streams')).toBeVisible();
  },
};

export const LaidOut: Story = {
  play: async () => {
    const { nodes, edges, width } = drawn(source);
    const at = (id: string) => nodes.find((node) => node.id === id)?.y ?? -1;
    // Each below what leads to it, and what leads back up does not push it down.
    await expect(at('panel')).toBeLessThan(at('gateway'));
    await expect(at('gateway')).toBeLessThan(at('store'));
    await expect(at('store')).toBe(at('machine'));
    await expect(edges).toHaveLength(5);
    // None over another.
    for (const a of nodes)
      for (const b of nodes)
        if (a.id < b.id && a.y === b.y)
          await expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(NODE.width);
    await expect(nodes.every(({ x }) => x >= 0 && x + NODE.width <= width)).toBe(true);
    // Round and round, alone, and to what is not there.
    const ring = JSON.stringify({
      nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c', label: 'x'.repeat(300) }],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'a' },
        { from: 'c', to: 'c' },
        { from: 'a', to: 'gone' },
      ],
    });
    await expect(drawn(ring).nodes).toHaveLength(3);
    await expect(drawn(ring).edges).toHaveLength(3);
    await expect(drawn(ring).nodes.find(({ id }) => id === 'c')?.lines).toHaveLength(4);
    for (const text of [
      '',
      '[]',
      '{}',
      '{"nodes":[]}',
      '{"nodes":"a"}',
      '{"nodes":[{"label":"a"}]}',
    ])
      await expect(drawingOf(text)).toBeNull();
  },
};
