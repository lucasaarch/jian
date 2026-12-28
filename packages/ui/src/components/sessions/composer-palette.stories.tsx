import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import type { ModelSelection } from '../../lib/api';
import { useComposerPalette } from './composer-palette';
import type { ModelEntry } from './model-menu';

const meta = { title: 'ChatHistory/Composer palette' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const entries: ModelEntry[] = [
  {
    provider: 'Atlas',
    providerId: 'atlas',
    name: 'Atlas Large',
    modelId: 'large',
    fast: true,
    efforts: ['low', 'medium', 'high'],
  },
  {
    provider: 'Atlas',
    providerId: 'atlas',
    name: 'Atlas Mini',
    modelId: 'mini',
    fast: false,
    efforts: ['low'],
  },
];
const skills = async () => [
  { name: 'design-system', description: 'Review layout and typography' },
  { name: 'release-notes', description: 'Summarize changes for a release' },
];
function Preview({ initial }: { initial: string }) {
  const [text, write] = useState(initial);
  const [value, select] = useState<ModelSelection | undefined>({
    providerId: 'atlas',
    modelId: 'large',
    reasoningEffort: 'medium',
  });
  const editor = useRef<HTMLTextAreaElement>(null);
  const current = entries.find((item) => item.modelId === value?.modelId);
  const palette = useComposerPalette(
    { entries, current, value, select, busy: false, skills, newChat: () => write('') },
    editor,
    text,
    write,
    true,
  );
  return (
    <main className="mx-auto grid min-h-96 max-w-2xl content-end p-4">
      {palette.popup}
      <div className="composer-box">
        <div className="relative grid min-w-0">
          {palette.highlight}
          <textarea
            {...palette.field}
            ref={editor}
            aria-label="Message to Atlas"
            rows={1}
            maxLength={8000}
            value={text}
            onChange={(event) => {
              write(event.target.value);
              palette.position(event.target);
            }}
            onKeyDown={palette.keyDown}
          />
        </div>
      </div>
    </main>
  );
}
export const Commands: Story = {
  render: () => <Preview initial="/" />,
  play: async ({ canvasElement }) => {
    const field = canvasElement.querySelector('textarea');
    if (!field) return;
    field.setSelectionRange(field.value.length, field.value.length);
    field.focus();
  },
};
export const Skills: Story = { render: () => <Preview initial="Use $" />, play: Commands.play };
export const Models: Story = { render: () => <Preview initial="/model " />, play: Commands.play };
export const Effort: Story = { render: () => <Preview initial="/effort " />, play: Commands.play };
