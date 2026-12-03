import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen } from 'storybook/test';
import { ArtifactIcon } from './ArtifactIcon';

const meta = {
  title: 'Components/Artifacts/Icon',
  component: ArtifactIcon,
  args: { kind: 'html', size: 24 },
} satisfies Meta<typeof ArtifactIcon>;

export default meta;
type Story = StoryObj<typeof meta>;

const kinds = ['html', 'react', 'markdown', 'mermaid', 'deck', 'sheet', 'diagram', 'unknown'];

/** Each kind its own, and one there is no sign for has that of a file. */
export const EachKind: Story = {
  render: ({ size }) => (
    <ul className="flex flex-wrap gap-6 text-xs text-muted">
      {kinds.map((kind) => (
        <li key={kind} className="grid justify-items-center gap-2">
          <ArtifactIcon kind={kind} size={size} />
          {kind}
        </li>
      ))}
    </ul>
  ),
  play: async () => {
    const drawn = screen
      .getAllByRole('listitem')
      .map((item) => item.querySelector('svg')?.innerHTML);
    await expect(new Set(drawn).size).toBe(kinds.length);
  },
};
