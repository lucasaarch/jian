import type { Meta, StoryObj } from '@storybook/react-vite';
import { X } from 'lucide-react';
import { expect, screen, userEvent, waitFor, within } from 'storybook/test';
import { useShellStore } from '../stores/shellStore';
import { MarkdownReader } from './MarkdownReader';
import { Page } from './Page';
import { Shell } from './shell/Shell';
import { Inspector } from './shell/slots';
import { ToolbarButton } from './ToolbarButton';

const padding = 'A paragraph of supporting material.\n\n'.repeat(40);
const documentText = `# Overview\n\nReview this first.\n\n${padding}## Follow-up\n\nreview each item.\n\n${padding}`;
const meta = {
  title: 'Components/Markdown Reader',
  component: MarkdownReader,
  args: { text: documentText, label: 'Skill' },
  parameters: { layout: 'fullscreen' },
  render: (args) => (
    <div className="h-dvh">
      <Shell>
        {args.layout === 'inspector' ? (
          <Inspector veil>
            <div className="under-toolbar min-h-0 flex-1 overflow-y-auto px-4">
              <MarkdownReader {...args} />
            </div>
          </Inspector>
        ) : (
          <Page title="Review">
            <MarkdownReader {...args} />
          </Page>
        )}
      </Shell>
    </div>
  ),
} satisfies Meta<typeof MarkdownReader>;

export default meta;
type Story = StoryObj<typeof meta>;

const toolbar = () =>
  screen.getByRole('textbox', { name: 'Search skill' }).closest('[data-toolbar]');

export const ReadsInPage: Story = {
  play: async () => {
    const field = await screen.findByRole('textbox', { name: 'Search skill' });
    await expect(toolbar()).toHaveAttribute('data-toolbar', 'content');
    await expect(field.getBoundingClientRect().width).toBeLessThan(200);

    const contents = screen.getByRole('button', { name: 'Skill contents' });
    const matchCase = screen.getByRole('button', { name: 'Match case' });
    await expect(contents.getBoundingClientRect().left).toBeGreaterThan(
      matchCase.getBoundingClientRect().left,
    );
    await userEvent.click(contents);
    const menu = screen.getByRole('navigation', { name: 'Skill contents' });
    await userEvent.click(within(menu).getByRole('button', { name: 'Follow-up' }));
    await expect(contents).toHaveAttribute('aria-expanded', 'false');
    const heading = screen.getByRole('heading', { name: 'Follow-up' });
    const scroller = heading.closest('.under-toolbar');
    await waitFor(() => {
      const inset =
        heading.getBoundingClientRect().top - (scroller?.getBoundingClientRect().top ?? 0);
      expect(inset).toBeGreaterThanOrEqual(79);
      expect(inset).toBeLessThanOrEqual(82);
    });

    await userEvent.type(field, 'review');
    await expect(screen.getByText('1/2')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Next match' }));
    await expect(screen.getByText('2/2')).toBeVisible();
    const instructions = screen.getByRole('article', { name: 'Skill instructions' });
    await expect(instructions.querySelector('mark[aria-current]')).toHaveTextContent('review');
    await userEvent.type(field, '{Shift>}{Enter}{/Shift}');
    await expect(screen.getByText('1/2')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Match case' }));
    await expect(screen.getByText('1/1')).toBeVisible();
    await userEvent.type(field, '{Escape}');
    await expect(field).toHaveValue('');
    await expect(instructions.querySelector('mark')).toBeNull();
  },
};

export const ReadsInInspector: Story = {
  args: {
    layout: 'inspector',
    end: <ToolbarButton icon={X} label="Close preview" onClick={() => {}} />,
  },
  beforeEach: () => {
    const store = useShellStore.getState();
    const before = store.inspectorOpen;
    store.set({ inspectorOpen: true });
    return () => useShellStore.getState().set({ inspectorOpen: before });
  },
  play: async () => {
    const field = await screen.findByRole('textbox', { name: 'Search skill' });
    await expect(toolbar()).toHaveAttribute('data-toolbar', 'inspector');
    const contents = screen.getByRole('button', { name: 'Skill contents' });
    const close = screen.getByRole('button', { name: 'Close preview' });
    await expect(contents.parentElement?.nextElementSibling).toBe(close);
    await userEvent.click(contents);
    await expect(screen.getByRole('navigation', { name: 'Skill contents' })).toBeVisible();
    await userEvent.click(contents);
    await userEvent.type(field, 'review');
    await expect(screen.getByText('1/2')).toBeVisible();
    await userEvent.keyboard('{Enter}');
    await expect(screen.getByText('2/2')).toBeVisible();
  },
};
