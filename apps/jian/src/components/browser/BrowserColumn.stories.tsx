import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fireEvent, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { addressOf, placeOf, siteOf } from '../../lib/addresses';
import { mac } from '../../lib/platform';
import * as desktop from '../../platform/desktop';
import { openLink } from '../../platform/openExternalUrl';
import { useShellStore } from '../../stores/shellStore';
import { Dialog } from '../Dialog';
import { Shell } from '../shell/Shell';
import { Inspector } from '../shell/slots';
import { BrowserColumn } from './BrowserColumn';

let conversations = 0;
const tab = (id: number, title: string, more: Partial<desktop.BrowserTab> = {}) => ({
  id,
  title,
  url: `https://${title.toLowerCase().replaceAll(' ', '-')}.example/`,
  loading: false,
  agent: false,
  ...more,
});
const state: desktop.BrowserState = {
  tabs: [
    tab(1, 'Atlas'),
    tab(2, 'Field notes', { agent: true }),
    tab(3, 'Weather', { loading: true }),
  ],
  active: 1,
  canGoBack: true,
  canGoForward: false,
  favorite: false,
  error: null,
  downloads: [],
};
const blank: desktop.BrowserState = {
  ...state,
  tabs: [...state.tabs, tab(4, '', { url: '' })],
  active: 4,
  canGoBack: false,
};
const places: desktop.BrowserPlaces = {
  favorites: [{ url: 'https://atlas.example/', title: 'Atlas' }],
  recents: [
    { url: 'https://docs.example/guide/', title: 'The guide' },
    { url: 'https://untitled.example/', title: '' },
  ],
};

const meta = {
  title: 'Components/Browser/Column',
  component: BrowserColumn,
  parameters: { layout: 'fullscreen' },
  args: { conversation: '', agentName: 'Mira', open: true as boolean, onClose: fn() },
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
    conversations += 1;
    args.conversation = `agent/thread-${conversations}`;
    useShellStore.setState({ inspectorOpen: true, inspectorWidth: null, sidebarWidth: null });
    mocked(desktop.browserState).mockResolvedValue(state);
    mocked(desktop.browserGo).mockClear().mockResolvedValue(true);
    mocked(desktop.browserAct).mockClear().mockResolvedValue();
    mocked(desktop.newBrowserTab).mockClear().mockResolvedValue(4);
    mocked(desktop.selectBrowserTab).mockClear().mockResolvedValue();
    mocked(desktop.closeBrowserTab).mockClear().mockResolvedValue();
    mocked(desktop.showBrowser).mockClear().mockResolvedValue();
    mocked(desktop.hideBrowser).mockClear().mockResolvedValue();
    mocked(desktop.copyBrowserPicture).mockResolvedValue(true);
    mocked(desktop.browserPlaces).mockResolvedValue(places);
    mocked(desktop.setBrowserFavorite).mockClear().mockResolvedValue();
    mocked(desktop.forgetBrowserPlace).mockClear().mockResolvedValue();
    mocked(desktop.clearBrowser).mockClear().mockResolvedValue();
    mocked(desktop.cookieSources).mockResolvedValue([
      { id: 'chrome', name: 'Chrome' },
      { id: 'safari', name: 'Safari' },
    ]);
    mocked(desktop.importCookies).mockClear().mockResolvedValue({ imported: 12, refused: 1 });
    mocked(desktop.reopenBrowserTab).mockClear().mockResolvedValue(true);
    mocked(desktop.takeBrowserClose).mockClear().mockResolvedValue();
    mocked(desktop.cancelDownload).mockClear().mockResolvedValue();
    mocked(desktop.openDownload).mockClear().mockResolvedValue(true);
    mocked(desktop.revealDownload).mockClear().mockResolvedValue(true);
    mocked(desktop.forgetDownloads).mockClear().mockResolvedValue();
    mocked(desktop.onBrowserKeys).mockResolvedValue(() => undefined);
    mocked(openLink).mockClear().mockResolvedValue();
  },
} satisfies Meta<typeof BrowserColumn>;

export default meta;
type Story = Omit<StoryObj<typeof meta>, 'args'> & { args?: Partial<typeof meta.args> };

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const address = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Address' });
const loaded = () => waitFor(() => expect(address()).toHaveValue('https://atlas.example/'));
const choose = async (item: string | RegExp) => {
  await userEvent.click(button('Browser options'));
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
};
const toast = async (text: RegExp) =>
  expect(await screen.findByText(text, undefined, { timeout: 3000 })).toBeInTheDocument();
const press = (key: string) =>
  fireEvent.keyDown(document, { key, metaKey: mac, ctrlKey: !mac, bubbles: true });

/** It is kept over its place in the column, under its bar, and what acts on it does. */
export const Shown: Story = {
  play: async ({ args }) => {
    await loaded();
    await waitFor(() => {
      const [conversation, at] = mocked(desktop.showBrowser).mock.lastCall ?? [];
      const column = screen.getByRole('complementary', { name: 'Inspector' });
      const { right, bottom } = column.getBoundingClientRect();
      expect(conversation).toBe(args.conversation);
      expect(Math.round((at?.left ?? 0) + (at?.width ?? 0))).toBe(Math.round(right));
      expect(Math.round((at?.top ?? 0) + (at?.height ?? 0))).toBe(Math.round(bottom));
      // Its two rows, what is around them and the line under them.
      expect(at?.top).toBe(81);
    });
    await userEvent.click(button('Back in the page'));
    await expect(desktop.browserAct).toHaveBeenCalledWith(args.conversation, 'back');
    await expect(button('Forward in the page')).toBeDisabled();
    await userEvent.click(button('Reload'));
    await expect(desktop.browserAct).toHaveBeenLastCalledWith(args.conversation, 'reload');
    await userEvent.click(button('Add to favorites'));
    await expect(desktop.setBrowserFavorite).toHaveBeenCalledWith(args.conversation, null, true);
    await userEvent.click(button('Close browser'));
    await expect(args.onClose).toHaveBeenCalled();
  },
};

/** As its column is dragged it keeps to both edges, at each place it is put on the way. */
export const Resized: Story = {
  play: async () => {
    await loaded();
    await waitFor(() => expect(desktop.showBrowser).toHaveBeenCalled());
    const frame = () => new Promise(requestAnimationFrame);
    // It is followed for a while after it opens, and would hide one that is followed late.
    await new Promise((done) => setTimeout(done, 800));
    const handle = screen.getByRole('separator', { name: 'Resize inspector' });
    const column = screen.getByRole('complementary', { name: 'Inspector' });
    // There is no pointer to capture.
    handle.setPointerCapture = () => undefined;
    const from = handle.getBoundingClientRect().left;
    mocked(desktop.showBrowser).mockClear();
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: from });
    const wide = column.getBoundingClientRect().width;
    const move = (by: number) =>
      handle.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: from + by }),
      );
    // In a frame and by itself, as a hand's is: what React and motion do about it is theirs to time.
    for (const by of [10, 45, 70, 40, 10, -15]) {
      await frame();
      move(by);
    }
    await frame();
    await frame();
    await expect(column.getBoundingClientRect().width).toBe(wide + 15);
    fireEvent.pointerUp(handle, { pointerId: 1 });
    await frame();
    const put = mocked(desktop.showBrowser).mock.calls.map(([, at]) => at);
    await expect(put.length).toBeGreaterThanOrEqual(6);
    for (const { left, width } of put) await expect(left + width).toBe(window.innerWidth);
  },
};

/** Each is gone to and closed, by the pointer and by the keyboard. */
export const Tabs: Story = {
  play: async ({ args }) => {
    await loaded();
    const tabs = () => screen.getAllByRole('tab');
    await expect(tabs().map((one) => one.textContent)).toEqual(['Atlas', 'Field notes', 'Weather']);
    await expect(tabs()[0]).toHaveAttribute('aria-selected', 'true');
    await expect(within(tabs()[2] as HTMLElement).getByLabelText('Loading')).toBeInTheDocument();
    // The one the agent works in says so.
    await expect(tabs()[1]).toHaveAttribute('title', expect.stringContaining('Mira works in this'));
    await expect(tabs()[0]).not.toHaveAttribute('title', expect.stringContaining('works in'));
    await userEvent.click(tabs()[1] as HTMLElement);
    await expect(desktop.selectBrowserTab).toHaveBeenLastCalledWith(args.conversation, 2);
    await userEvent.click(button('Close Field notes'));
    await expect(desktop.closeBrowserTab).toHaveBeenLastCalledWith(args.conversation, 2);
    fireEvent(tabs()[2] as HTMLElement, new MouseEvent('auxclick', { button: 1, bubbles: true }));
    await expect(desktop.closeBrowserTab).toHaveBeenLastCalledWith(args.conversation, 3);
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowLeft' });
    await expect(desktop.selectBrowserTab).toHaveBeenLastCalledWith(args.conversation, 3);
    await userEvent.click(button('New tab'));
    await expect(desktop.newBrowserTab).toHaveBeenCalledWith(args.conversation);
  },
};

/** Both rows begin and end at the same place, with as much between them as under them. */
export const Aligned: Story = {
  play: async () => {
    await loaded();
    const box = (element: Element | null) => (element as Element).getBoundingClientRect();
    const column = box(screen.getByRole('complementary', { name: 'Inspector' }).firstElementChild);
    const front = box(screen.getByRole('tab', { selected: true }).parentElement);
    const [back, dots, close, plus] = [
      box(button('Back in the page')),
      box(button('Browser options')),
      box(button('Close browser')),
      box(button('New tab')),
    ];
    const bar = box(button('Back in the page').parentElement);
    const apart = (a: number, b: number) => Math.round(a - b);
    // The column's own line is a pixel.
    await expect(apart(front.left, column.left) - 1).toBe(8);
    await expect(apart(back.left, front.left)).toBe(0);
    await expect(apart(column.right, close.right)).toBe(8);
    await expect(apart(dots.right, close.right)).toBe(0);
    await expect(apart(dots.left, close.left)).toBe(0);
    await expect(apart(front.top, column.top)).toBe(8);
    await expect(apart(back.top, front.bottom)).toBe(8);
    await expect(apart(back.top, close.bottom)).toBe(8);
    await expect(apart(bar.bottom, back.bottom) - 1).toBe(8);
    await expect([front, plus, close, back, dots].map(({ height }) => height)).toEqual(
      Array(5).fill(28),
    );
  },
};

/** However many there are, they stay in their place, and the one in front is in sight. */
export const ManyTabs: Story = {
  beforeEach: () => {
    const tabs = Array.from({ length: 30 }, (_, at) => tab(at + 1, `A page with a name ${at + 1}`));
    mocked(desktop.browserState).mockResolvedValue({ ...state, tabs, active: 27 });
  },
  play: async () => {
    await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(30));
    const list = screen.getByRole('tablist').getBoundingClientRect();
    await waitFor(() => {
      const front = screen.getByRole('tab', { selected: true }).getBoundingClientRect();
      expect(front.left).toBeGreaterThanOrEqual(list.left - 1);
      expect(front.right).toBeLessThanOrEqual(list.right + 1);
      const close = button('Close A page with a name 27').getBoundingClientRect();
      expect(close.right).toBeLessThanOrEqual(list.right + 1);
    });
    await expect(button('New tab').getBoundingClientRect().right).toBeLessThanOrEqual(
      button('Close browser').getBoundingClientRect().left,
    );
  },
};

/** The keys of the app, pressed in it or in the page. */
export const Keys: Story = {
  play: async ({ args }) => {
    await loaded();
    press('t');
    await expect(desktop.newBrowserTab).toHaveBeenCalledTimes(1);
    press('r');
    await expect(desktop.browserAct).toHaveBeenLastCalledWith(args.conversation, 'reload');
    press('l');
    await expect(address()).toHaveFocus();
    const [pressed] = mocked(desktop.onBrowserKeys).mock.lastCall ?? [];
    pressed?.('t', false);
    await expect(desktop.newBrowserTab).toHaveBeenCalledTimes(2);
    await expect(desktop.takeBrowserClose).toHaveBeenLastCalledWith(true);
    pressed?.('w', false);
    await expect(desktop.closeBrowserTab).toHaveBeenLastCalledWith(args.conversation, 1);
    pressed?.('t', true);
    await expect(desktop.reopenBrowserTab).toHaveBeenCalledWith(args.conversation);
    await expect(desktop.newBrowserTab).toHaveBeenCalledTimes(2);
    // Under a menu they are the menu's, and of the window once nobody sees a tab.
    await userEvent.click(button('Browser options'));
    await waitFor(() => expect(desktop.takeBrowserClose).toHaveBeenLastCalledWith(false));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(desktop.takeBrowserClose).toHaveBeenLastCalledWith(true));
    pressed?.('b', true);
    await waitFor(() => expect(useShellStore.getState().inspectorOpen).toBe(false));
  },
};

/** A new tab says where the person was, and what they keep. */
export const NewTab: Story = {
  beforeEach: () => {
    mocked(desktop.browserState).mockResolvedValue(blank);
  },
  play: async ({ args }) => {
    const field = await screen.findByRole('textbox', { name: 'Search or type an address' });
    await waitFor(() => expect(field).toHaveFocus());
    await expect(desktop.showBrowser).not.toHaveBeenCalled();
    const favorites = await screen.findByRole('region', { name: 'Favorites' });
    const recents = screen.getByRole('region', { name: 'Recents' });
    await userEvent.click(within(favorites).getByText('Atlas'));
    await expect(desktop.browserGo).toHaveBeenLastCalledWith(
      args.conversation,
      'https://atlas.example/',
    );
    await userEvent.click(button('Remove Atlas from favorites'));
    await expect(desktop.setBrowserFavorite).toHaveBeenLastCalledWith(
      args.conversation,
      places.favorites[0],
      false,
    );
    await userEvent.click(button('Add The guide to favorites'));
    await expect(desktop.setBrowserFavorite).toHaveBeenLastCalledWith(
      args.conversation,
      places.recents[0],
      true,
    );
    // One with no name goes by where it is.
    await userEvent.click(
      within(recents).getByRole('button', { name: /^Remove untitled.example/ }),
    );
    await expect(desktop.forgetBrowserPlace).toHaveBeenLastCalledWith(
      args.conversation,
      'https://untitled.example/',
    );
    await userEvent.type(field, 'how tall is it{Enter}');
    await expect(desktop.browserGo).toHaveBeenLastCalledWith(
      args.conversation,
      'https://duckduckgo.com/?q=how%20tall%20is%20it',
    );
  },
};

/** With none open yet, and nowhere to go back to. */
export const NothingYet: Story = {
  beforeEach: () => {
    mocked(desktop.browserState).mockResolvedValue({ ...state, tabs: [], active: null });
    mocked(desktop.browserPlaces).mockResolvedValue({ favorites: [], recents: [] });
  },
  play: async ({ args }) => {
    await expect(await screen.findByText(/Mira can open them too/)).toBeVisible();
    await expect(button('Add to favorites')).toBeDisabled();
    await userEvent.type(address(), 'atlas.example{Enter}');
    await expect(desktop.browserGo).toHaveBeenCalledWith(
      args.conversation,
      'https://atlas.example',
    );
  },
};

/** What is typed is not written over by where the page goes meanwhile. */
export const Typing: Story = {
  play: async () => {
    await loaded();
    await userEvent.clear(address());
    await userEvent.type(address(), 'elsew');
    mocked(desktop.browserState).mockResolvedValue({
      ...state,
      tabs: [tab(1, 'Moved'), ...state.tabs.slice(1)],
    });
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Moved' })).toBeInTheDocument());
    await expect(address()).toHaveValue('elsew');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(address()).toHaveValue('https://moved.example/'));
    // Escape left the address, and not the column.
    await expect(useShellStore.getState().inspectorOpen).toBe(true);
  },
};

/** What can be done with the page, behind the three dots. */
export const Options: Story = {
  play: async ({ args }) => {
    await loaded();
    await choose('Copy a picture of the page');
    await expect(desktop.copyBrowserPicture).toHaveBeenCalledWith(args.conversation);
    await toast(/picture of the page was copied/);
    await choose('Open in your browser');
    await expect(openLink).toHaveBeenCalledWith('https://atlas.example/');
    await choose('Reload without the cache');
    await expect(desktop.browserAct).toHaveBeenLastCalledWith(args.conversation, 'reloadAll');
  },
};

/** What cannot be taken back is asked about first. */
export const Clearing: Story = {
  play: async ({ args }) => {
    await loaded();
    await choose(/Clear cookies/);
    const dialog = await screen.findByRole('dialog', { name: 'Clear cookies' });
    await expect(within(dialog).getByText(/signed out of every site/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await expect(desktop.clearBrowser).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    for (const [item, what, done] of [
      ['Clear browsing history', 'history', /history cleared/],
      ['Clear cookies', 'cookies', /Cookies cleared/],
      ['Clear cache', 'cache', /Cache cleared/],
    ] as const) {
      await choose(new RegExp(item));
      await userEvent.click(await screen.findByRole('button', { name: item }));
      await expect(desktop.clearBrowser).toHaveBeenLastCalledWith(args.conversation, what);
      await toast(done);
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
  },
};

/** What the agent can do with the logins is said before they are brought. */
export const ImportsCookies: Story = {
  play: async ({ args }) => {
    await loaded();
    await choose('Import cookies from Chrome…');
    const dialog = await screen.findByRole('dialog', { name: 'Import cookies from Chrome' });
    await waitFor(() =>
      expect(within(dialog).getByText(/Mira can read those sites in your name/)).toBeVisible(),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Only atlas.example' }));
    await expect(desktop.importCookies).toHaveBeenLastCalledWith(
      args.conversation,
      'chrome',
      'atlas.example',
    );
    await toast(/12 cookies came from Chrome, and 1 could not/);
    // Signed in from here on.
    await expect(desktop.browserAct).toHaveBeenLastCalledWith(args.conversation, 'reload');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    mocked(desktop.importCookies).mockRejectedValue('Give Jian Full Disk Access.');
    await choose('Import cookies from Safari…');
    await userEvent.click(await screen.findByRole('button', { name: 'All sites' }));
    await expect(desktop.importCookies).toHaveBeenLastCalledWith(args.conversation, 'safari', null);
    await toast(/Full Disk Access/);
  },
};

/** Where nothing is brought from, there is nothing to choose. */
export const NoCookieSources: Story = {
  beforeEach: () => {
    mocked(desktop.cookieSources).mockResolvedValue([]);
  },
  play: async () => {
    await loaded();
    await userEvent.click(button('Browser options'));
    await expect(await screen.findByRole('menuitem', { name: 'Copy address' })).toBeInTheDocument();
    await expect(screen.queryByRole('menuitem', { name: /Import/ })).not.toBeInTheDocument();
  },
};

/** What could not be opened says why, in the page's place. */
export const Failed: Story = {
  beforeEach: () => {
    mocked(desktop.browserState).mockResolvedValue({
      ...state,
      error: 'A server with the specified hostname could not be found.',
    });
  },
  play: async ({ args }) => {
    await expect(await screen.findByRole('alert')).toHaveTextContent('could not be found');
    await expect(desktop.showBrowser).not.toHaveBeenCalled();
    await expect(button('Add to favorites')).toBeDisabled();
    await userEvent.click(button('Try again'));
    await expect(desktop.browserAct).toHaveBeenLastCalledWith(args.conversation, 'reload');
  },
};

const download = (id: number, name: string, more: Partial<desktop.BrowserDownload> = {}) => ({
  id,
  name,
  received: 0,
  total: null,
  state: 'done' as const,
  error: null,
  ...more,
});

/** What the pages brought, and what can be done with it. */
export const Downloads: Story = {
  beforeEach: () => {
    mocked(desktop.browserState).mockResolvedValue({
      ...state,
      downloads: [
        download(4, 'a recording with a long name that does not fit in its row.mov', {
          state: 'going',
          received: 31_400_000,
          total: 125_600_000,
        }),
        download(3, 'report.pdf'),
        download(2, 'archive.zip', { state: 'failed', error: 'The connection was lost.' }),
        download(1, 'song.mp3', { state: 'cancelled' }),
      ],
    });
  },
  play: async ({ args }) => {
    await loaded();
    const trigger = button('Downloads');
    await expect(within(trigger).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '25');
    // It stands among the others, and takes nothing from them.
    const { height, top } = trigger.getBoundingClientRect();
    await expect([height, top]).toEqual([28, button('Reload').getBoundingClientRect().top]);
    await userEvent.click(trigger);
    const list = await screen.findByRole('dialog', { name: 'Downloads' });
    await waitFor(() => expect(mocked(desktop.showBrowser).mock.lastCall?.[2]).toBe(true));
    await waitFor(() => expect(within(list).getByText(/31.4 MB of 125.6 MB/)).toBeVisible());
    await expect(within(list).getByText('The connection was lost.')).toBeVisible();
    await userEvent.click(within(list).getByTitle('Open report.pdf'));
    await expect(desktop.openDownload).toHaveBeenCalledWith(3);
    await userEvent.click(within(list).getByRole('button', { name: 'Show report.pdf in Finder' }));
    await expect(desktop.revealDownload).toHaveBeenCalledWith(3);
    await userEvent.click(within(list).getByRole('button', { name: /^Cancel a recording/ }));
    await expect(desktop.cancelDownload).toHaveBeenCalledWith(4);
    await userEvent.click(within(list).getByRole('button', { name: 'Clear the list' }));
    await expect(desktop.forgetDownloads).toHaveBeenCalledWith(args.conversation);
    mocked(desktop.openDownload).mockResolvedValue(false);
    await userEvent.click(within(list).getByTitle('Open report.pdf'));
    await toast(/not there any more/);
  },
};

/** Under a dialog it is seen through a hole in the app: over the app, it would be over the dialog. */
export const UnderADialog: Story = {
  render: function Render(args) {
    const [open, setOpen] = useState(false);
    return (
      <div className="h-dvh bg-canvas text-ink">
        <Shell>
          <Inspector>
            <BrowserColumn {...args} />
          </Inspector>
          <button type="button" onClick={() => setOpen(true)}>
            Ask
          </button>
        </Shell>
        <Dialog open={open} title="Anything" onOpenChange={setOpen}>
          <p>It is read.</p>
        </Dialog>
      </div>
    );
  },
  play: async ({ args, canvasElement }) => {
    await loaded();
    // Where it comes to rest, once the column is open.
    const last = () => mocked(desktop.showBrowser).mock.lastCall?.[1];
    await waitFor(() => expect((last()?.left ?? 0) + (last()?.width ?? 0)).toBe(window.innerWidth));
    const [, at] = mocked(desktop.showBrowser).mock.lastCall ?? [];
    await expect(mocked(desktop.showBrowser).mock.lastCall?.[2]).toBe(false);
    let app: HTMLElement = canvasElement;
    while (app.parentElement && app.parentElement !== document.body) app = app.parentElement;
    for (const _ of [1, 2]) {
      await userEvent.click(button('Ask'));
      const dialog = await screen.findByRole('dialog', { name: 'Anything' });
      await waitFor(() =>
        expect(desktop.showBrowser).toHaveBeenLastCalledWith(args.conversation, at, true),
      );
      // The hole is where the page is, and nothing of the document is in it but the dialog.
      const [x, y] = [(at?.left ?? 0) + 4, (at?.top ?? 0) + (at?.height ?? 0) - 4];
      await expect(app.style.clipPath).toContain(`${at?.left}px ${at?.top}px`);
      await expect(getComputedStyle(document.body).backgroundColor).toBe('rgba(0, 0, 0, 0)');
      await expect(
        document.elementsFromPoint(x, y).filter((element) => app.contains(element)),
      ).toEqual([]);
      await expect(app).not.toContainElement(dialog);
      await userEvent.keyboard('{Escape}');
      await waitFor(() =>
        expect(desktop.showBrowser).toHaveBeenLastCalledWith(args.conversation, at, false),
      );
      await waitFor(() => expect(app.style.clipPath).toBe(''));
      await expect(document.documentElement).not.toHaveClass('page-under');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
    // It never left, or it would have been drawn anew.
    await expect(desktop.hideBrowser).toHaveBeenCalledTimes(1);
  },
};

/** The column closes, and the page is taken away at once. */
export const Closed: Story = {
  args: { open: false },
  play: async () => {
    await waitFor(() => expect(desktop.hideBrowser).toHaveBeenCalled());
    await expect(desktop.showBrowser).not.toHaveBeenCalled();
    // Its keys are not its while nobody sees it.
    press('t');
    await expect(desktop.newBrowserTab).not.toHaveBeenCalled();
  },
};

export const Addresses: Story = {
  play: async () => {
    for (const [typed, address] of [
      ['atlas.example/a?b', 'https://atlas.example/a?b'],
      ['  http://atlas.example ', 'http://atlas.example'],
      ['localhost:3000/x', 'http://localhost:3000/x'],
      ['127.0.0.1:8080', 'http://127.0.0.1:8080'],
      ['[::1]:8080', 'http://[::1]:8080'],
      ['localhost.example', 'https://localhost.example'],
      ['file:///etc/hosts', 'file:///etc/hosts'],
      ['two words', 'https://duckduckgo.com/?q=two%20words'],
      ['javascript:alert(1)', 'https://duckduckgo.com/?q=javascript%3Aalert(1)'],
      ['word', 'https://duckduckgo.com/?q=word'],
    ] as const)
      await expect(addressOf(typed)).toBe(address);
    await expect(placeOf('https://docs.example/guide/?a#b')).toBe('docs.example/guide');
    await expect(placeOf('not one')).toBe('not one');
    await expect(siteOf('https://app.docs.example/x')).toBe('app.docs.example');
    await expect(siteOf('about:blank')).toBeNull();
    await expect(siteOf('')).toBeNull();
  },
};
