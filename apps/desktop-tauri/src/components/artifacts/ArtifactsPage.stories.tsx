import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import * as api from '../../platform/artifactsApi';
import { artifact, FRAMES, mockArtifacts } from '../../storybook/artifacts';
import { ArtifactsPage } from './ArtifactsPage';

let gateways = 0;

const sources: Record<string, string> = {
  html: '<!doctype html><style>body{margin:0;height:100vh;display:grid;place-items:center;background:linear-gradient(135deg,#0b1020,#2a4bd8);color:#fff;font:700 120px system-ui}</style>Jian',
  markdown:
    '# Launch plan\n\nWhat is **left**:\n\n- the page\n- the post\n\n> Nothing goes out on a Friday.',
  sheet: 'Service,Hours,Total\nEC2,720,=B2*0.1\nRDS,720,=B3*0.2\nTotal,,=SUM(C2:C3)',
  deck: JSON.stringify({
    slides: [
      '<div style="height:100%;display:grid;place-items:center;background:#f3e9d2;font-size:120px">Pitch</div>',
    ],
  }),
  mermaid: 'graph LR\n A[Message] --> B{Asked?} --> C[Answer]',
  diagram: JSON.stringify({
    nodes: [{ id: 'Panel' }, { id: 'Gateway' }, { id: 'Store' }],
    edges: [
      { from: 'Panel', to: 'Gateway' },
      { from: 'Gateway', to: 'Store' },
    ],
  }),
};

const meta = {
  title: 'Components/Artifacts/All',
  component: ArtifactsPage,
  parameters: { layout: 'fullscreen' },
  args: { gatewayUrl: '', onOpen: fn(), onOpenFolder: fn() },
  render: (args) => (
    <div className="flex h-dvh flex-col bg-canvas text-ink">
      <ArtifactsPage {...args} />
    </div>
  ),
  beforeEach: ({ args }) => {
    gateways += 1;
    // Each a gateway of its own, and all of them where the page they are drawn in is.
    args.gatewayUrl = `${FRAMES}/?${gateways}`;
    mockArtifacts(
      [
        artifact({ id: 'art-1', title: 'Landing page', kind: 'html', pinned: true }),
        artifact({ id: 'art-2', title: 'Launch plan' }),
        artifact({ id: 'art-3', title: 'Costs of the cloud', kind: 'sheet' }),
        artifact({ id: 'art-4', title: 'Pitch', kind: 'deck' }),
        artifact({ id: 'art-5', title: 'How a message goes', kind: 'mermaid' }),
        artifact({ id: 'art-6', title: 'How it fits', kind: 'diagram' }),
        artifact({ id: 'art-7', title: 'Old notes', folderId: 'folder-1' }),
      ],
      ({ kind }) => sources[kind] ?? '',
      ['Work', 'Home'],
    );
  },
} satisfies Meta<typeof ArtifactsPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Finds: Story = {
  play: async ({ args }) => {
    await userEvent.click(await screen.findByRole('button', { name: 'Landing page' }));
    await expect(args.onOpen).toHaveBeenCalledWith('art-1');
    await userEvent.type(screen.getByRole('searchbox'), 'cost');
    await waitFor(() => expect(screen.queryByText('Landing page')).toBeNull());
    await expect(screen.getByText('Costs of the cloud')).toBeVisible();
    await userEvent.type(screen.getByRole('searchbox'), ' nobody');
    await expect(await screen.findByText('None is like that.')).toBeVisible();
    await userEvent.clear(screen.getByRole('searchbox'));
    await userEvent.click(screen.getByRole('combobox', { name: 'Show' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Pinned' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Artifacts' })).getAllByRole('listitem'),
      ).toHaveLength(1),
    );
  },
};

export const Empty: Story = {
  beforeEach: () => {
    mockArtifacts([]);
  },
  play: async () => {
    await expect(await screen.findByText(/Nothing yet/)).toBeVisible();
  },
};

export const More: Story = {
  beforeEach: () => {
    mocked(api.listArtifacts).mockImplementation(async (_url, { cursor }) => ({
      items: [artifact({ id: cursor ?? 'first', title: cursor ? 'Older' : 'Newer' })],
      nextCursor: cursor ? null : '1',
    }));
  },
  play: async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await expect(await screen.findByText('Older')).toBeVisible();
    await expect(screen.getByText('Newer')).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  },
};

/** What each looks like, before it is opened. */
export const Previews: Story = {
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelectorAll('img')).toHaveLength(3), {
      timeout: 15_000,
    });
    await expect(canvasElement.querySelectorAll('iframe')).toHaveLength(0);
    await waitFor(() => expect(document.querySelectorAll('iframe')).toHaveLength(0));
    await expect(screen.getByText('72')).toBeInTheDocument();
    await expect(screen.getByText('Nothing goes out on a Friday.')).toBeInTheDocument();
  },
};

const tile = (title: string) =>
  screen.getByRole('button', { name: title }).closest('li') as HTMLElement;

export const Folders: Story = {
  play: async ({ args }) => {
    // What is in one is not among those in none, but it is found.
    await expect(await screen.findByRole('button', { name: 'Launch plan' })).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Old notes' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Folder Work' }));
    await expect(args.onOpenFolder).toHaveBeenCalledWith('folder-1');
    await userEvent.type(screen.getByRole('searchbox'), 'old');
    await expect(await screen.findByRole('button', { name: 'Old notes' })).toBeVisible();
    await userEvent.clear(screen.getByRole('searchbox'));

    await userEvent.click(await screen.findByRole('button', { name: 'New folder' }));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Name' }), 'Ideas{Enter}');
    await expect(await screen.findByRole('button', { name: 'Folder Ideas' })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await userEvent.click(within(tile('Launch plan')).getByRole('button', { name: /^More about/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Move to…' }));
    const ask = await screen.findByRole('dialog');
    await expect(
      within(ask).getByRole('button', { name: 'No folder', pressed: true }),
    ).toBeInTheDocument();
    await userEvent.click(within(ask).getByRole('button', { name: 'Ideas' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Launch plan' })).toBeNull());
    await expect(api.updateArtifact).toHaveBeenCalledWith(args.gatewayUrl, 'art-2', {
      folderId: 'folder-3',
    });
  },
};

/** Dragged onto a folder it goes into it; let go of anywhere else it goes back. */
export const Drags: Story = {
  play: async ({ args }) => {
    await screen.findByRole('button', { name: 'Launch plan' });
    const center = (element: Element) => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return { clientX: left + width / 2, clientY: top + height / 2 };
    };
    const drag = async (to: { clientX: number; clientY: number }) => {
      const button = screen.getByRole('button', { name: 'Launch plan' });
      const from = center(button);
      const at = { bubbles: true, isPrimary: true, pointerId: 1, button: 0, buttons: 1 };
      const send = async (target: EventTarget, type: string, where: object) => {
        target.dispatchEvent(new PointerEvent(type, { ...at, ...where }));
        await new Promise((resolve) => setTimeout(resolve, 40));
      };
      await send(button, 'pointerdown', from);
      for (const part of [0.1, 0.5, 1])
        await send(window, 'pointermove', {
          clientX: from.clientX + (to.clientX - from.clientX) * part,
          clientY: from.clientY + (to.clientY - from.clientY) * part,
        });
      await send(window, 'pointerup', { ...to, buttons: 0 });
      button.click();
    };
    await drag({ clientX: 5, clientY: 5 });
    await expect(api.updateArtifact).not.toHaveBeenCalled();
    await drag(center(screen.getByRole('button', { name: 'Folder Home' })));
    await waitFor(() =>
      expect(api.updateArtifact).toHaveBeenCalledWith(args.gatewayUrl, 'art-2', {
        folderId: 'folder-2',
      }),
    );
  },
};

export const InAFolder: Story = {
  args: { folderId: 'folder-1' },
  play: async ({ args }) => {
    await expect(await screen.findByRole('heading', { name: 'Work' })).toBeVisible();
    await expect(await screen.findByRole('button', { name: 'Old notes' })).toBeVisible();
    await expect(screen.queryByRole('button', { name: 'Launch plan' })).toBeNull();
    const menu = async (action: string) => {
      await userEvent.click(screen.getByRole('button', { name: /^More about (Work|Job)$/ }));
      await userEvent.click(await screen.findByRole('menuitem', { name: action }));
    };
    await menu('Rename');
    const field = await screen.findByRole('textbox', { name: 'Name' });
    await userEvent.clear(field);
    await userEvent.type(field, 'Job{Enter}');
    await expect(await screen.findByRole('heading', { name: 'Job' })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Artifacts' }));
    await expect(args.onOpenFolder).toHaveBeenCalledWith(null);
    await menu('Delete');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
    );
    await waitFor(() => expect(args.onOpenFolder).toHaveBeenCalledTimes(2));
  },
};
