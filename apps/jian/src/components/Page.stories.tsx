import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, userEvent } from 'storybook/test';
import { Button } from './Button';
import { Page } from './Page';
import { Group, Row } from './settings/parts';

const onGo = fn();

const meta = {
  title: 'Components/Page',
  component: Page,
  parameters: { layout: 'fullscreen' },
  args: {
    title: 'Providers',
    intro: 'The accounts your agents answer with.',
    outer: { label: 'Settings', onGo },
    actions: <Button size="sm">New</Button>,
    toolbar: <div className="h-9 flex-1 rounded-full bg-glass-hover" />,
    children: (
      <Group title="Accounts">
        <Row title="Personal" note="Subscription" />
      </Group>
    ),
  },
  render: (args) => (
    <div className="flex h-dvh flex-col bg-canvas text-ink">
      <Page {...args} />
    </div>
  ),
} satisfies Meta<typeof Page>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Everything in it begins at one edge. */
export const OneEdge: Story = {
  play: async ({ canvas, canvasElement }) => {
    const left = (element: Element | null) => element?.getBoundingClientRect().left;
    const edge = left(canvas.getByRole('heading', { level: 1 }));
    await expect(left(canvas.getByText(/The accounts/))).toBe(edge);
    await expect(left(canvas.getByRole('heading', { level: 2 }))).toBe(edge);
    await expect(left(canvasElement.querySelector('.bg-surface'))).toBe(edge);
    await expect(left(canvasElement.querySelector('.flex-1.bg-glass-hover'))).toBe(edge);
    await userEvent.click(canvas.getByRole('button', { name: 'Settings' }));
    await expect(onGo).toHaveBeenCalledOnce();
  },
};

export const Bare: Story = {
  args: { intro: undefined, outer: undefined, actions: undefined, toolbar: undefined },
};
