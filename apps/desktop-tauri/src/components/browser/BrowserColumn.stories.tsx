import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor } from 'storybook/test';
import { addressOf } from '../../lib/addresses';
import * as desktop from '../../platform/desktop';
import { useShellStore } from '../../stores/shellStore';
import { Dialog } from '../Dialog';
import { Shell } from '../shell/Shell';
import { Inspector } from '../shell/slots';
import { BrowserColumn } from './BrowserColumn';

let pages = 0;
const PICTURE =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const state: desktop.PageState = {
  url: 'https://example.com/',
  title: 'Example Domain',
  loading: false,
  canGoBack: true,
  canGoForward: false,
};

const meta = {
  title: 'Components/Browser/Column',
  component: BrowserColumn,
  parameters: { layout: 'fullscreen' },
  args: { page: '', agentName: 'Mira', open: true, onClose: fn() },
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <Shell>
        <Inspector>
          <BrowserColumn {...args} />
        </Inspector>
        <p className="p-6 text-sm text-muted">The conversation.</p>
      </Shell>
    </div>
  ),
  beforeEach: ({ args }) => {
    pages += 1;
    args.page = `agent/thread-${pages}`;
    useShellStore.setState({ inspectorOpen: true, inspectorWidth: null, sidebarWidth: null });
    mocked(desktop.pageState).mockResolvedValue(state);
    mocked(desktop.goToPage).mockResolvedValue(true);
    mocked(desktop.actOnPage).mockResolvedValue();
    mocked(desktop.showPage).mockClear().mockResolvedValue(true);
    mocked(desktop.hidePage).mockClear().mockResolvedValue();
    mocked(desktop.picturePage).mockResolvedValue(PICTURE);
  },
} satisfies Meta<typeof BrowserColumn>;

export default meta;
type Story = StoryObj<typeof meta>;

const button = (name: string) => screen.getByRole('button', { name });
const address = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Address' });

/** It is kept over its place in the column, under the bar, and goes with it. */
export const Shown: Story = {
  play: async ({ args }) => {
    await waitFor(() => expect(address()).toHaveValue('https://example.com/'));
    await waitFor(() => {
      const [page, at] = mocked(desktop.showPage).mock.lastCall ?? [];
      const column = screen.getByRole('complementary', { name: 'Inspector' });
      const { right, bottom } = column.getBoundingClientRect();
      expect(page).toBe(args.page);
      expect(Math.round((at?.left ?? 0) + (at?.width ?? 0))).toBe(Math.round(right));
      expect(Math.round((at?.top ?? 0) + (at?.height ?? 0))).toBe(Math.round(bottom));
      expect(at?.top).toBe(44);
    });
    await userEvent.click(button('Back in the page'));
    await expect(desktop.actOnPage).toHaveBeenCalledWith(args.page, 'back');
    await expect(button('Forward in the page')).toBeDisabled();
    await userEvent.click(button('Reload'));
    await expect(desktop.actOnPage).toHaveBeenLastCalledWith(args.page, 'reload');
    await userEvent.click(button('Close browser'));
    await expect(args.onClose).toHaveBeenCalled();
  },
};

/** With no page there is nothing to show, and the first address makes one. */
export const NothingOpen: Story = {
  beforeEach: () => {
    mocked(desktop.pageState).mockResolvedValue(null);
  },
  play: async ({ args }) => {
    await expect(screen.getByText(/ask Mira to open one/)).toBeVisible();
    await expect(button('Open in your browser')).toBeDisabled();
    await expect(desktop.showPage).not.toHaveBeenCalled();
    await userEvent.type(address(), 'example.com{Enter}');
    await expect(desktop.goToPage).toHaveBeenCalledWith(args.page, 'https://example.com');
  },
};

/** What is typed is not written over by where the page goes meanwhile. */
export const Typing: Story = {
  play: async () => {
    await waitFor(() => expect(address()).toHaveValue('https://example.com/'));
    await userEvent.clear(address());
    await userEvent.type(address(), 'elsew');
    mocked(desktop.pageState).mockResolvedValue({ ...state, url: 'https://moved.example/' });
    await new Promise((later) => setTimeout(later, 900));
    await expect(address()).toHaveValue('elsew');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(address()).toHaveValue('https://moved.example/'));
    // Escape left the address, and not the column.
    await expect(useShellStore.getState().inspectorOpen).toBe(true);
  },
};

/** Under a dialog a picture stands in for it: the page itself would be over the dialog. */
export const UnderADialog: Story = {
  render: (args) => (
    <div className="h-dvh bg-canvas text-ink">
      <Shell>
        <Inspector>
          <BrowserColumn {...args} />
        </Inspector>
        <p className="p-6 text-sm text-muted">The conversation.</p>
      </Shell>
      <Dialog open title="Anything" onOpenChange={fn()}>
        <p>It is read.</p>
      </Dialog>
    </div>
  ),
  play: async () => {
    await waitFor(() =>
      expect(
        screen.getByRole('complementary', { name: 'Inspector', hidden: true }).querySelector('img'),
      ).toHaveAttribute('src', PICTURE),
    );
    await waitFor(() => expect(desktop.hidePage).toHaveBeenCalled());
  },
};

/** The column closes, and the page is taken away at once. */
export const Closed: Story = {
  args: { open: false },
  play: async () => {
    await waitFor(() => expect(desktop.hidePage).toHaveBeenCalled());
    await expect(desktop.showPage).not.toHaveBeenCalled();
  },
};

export const Addresses: Story = {
  play: async () => {
    for (const [typed, address] of [
      ['example.com/a?b', 'https://example.com/a?b'],
      ['  http://example.com ', 'http://example.com'],
      ['localhost:3000/x', 'http://localhost:3000/x'],
      ['127.0.0.1:8080', 'http://127.0.0.1:8080'],
      ['localhost.example', 'https://localhost.example'],
    ] as const)
      await expect(addressOf(typed)).toBe(address);
  },
};
