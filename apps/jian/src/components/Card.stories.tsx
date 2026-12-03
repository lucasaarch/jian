import type { Meta, StoryObj } from '@storybook/react-vite';
import { Card } from './Card';

const meta = {
  title: 'Components/Card',
  component: Card,
  args: {
    children: <p className="text-sm text-muted">A reusable glass surface for flexible content.</p>,
  },
} satisfies Meta<typeof Card>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const PaddingOptions: Story = {
  render: () => (
    <div className="grid w-full max-w-lg grid-cols-2 gap-3 text-ink">
      {(['sm', 'md', 'lg', 'none'] as const).map((padding) => (
        <Card key={padding} padding={padding}>
          <div className="grid min-h-20 content-between gap-2">
            <span className="text-sm font-medium">{padding} padding</span>
            <span className="text-xs text-muted">Flexible content</span>
          </div>
        </Card>
      ))}
    </div>
  ),
};
