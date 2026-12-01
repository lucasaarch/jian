import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, mocked, screen, userEvent, waitFor, within } from 'storybook/test';
import { useLiveThreads } from '../../hooks/useThreads';
import { prepared, sizeText } from '../../lib/files';
import { saveFile } from '../../platform/saveFile';
import { account, message, mockThreads, picture, run, THREAD } from '../../storybook/threads';
import { AgentHome } from './AgentHome';

let gateways = 0;
let gateway: ReturnType<typeof mockThreads>;

function Live(props: Parameters<typeof AgentHome>[0]) {
  useLiveThreads(props.gatewayUrl);
  return (
    <div className="flex h-dvh flex-col bg-canvas text-ink">
      <AgentHome {...props} />
    </div>
  );
}

/** Files attached to what is said to an agent. */
const meta = {
  title: 'Components/Chat/Files',
  component: AgentHome,
  parameters: { layout: 'fullscreen' },
  args: {
    gatewayUrl: '',
    agent: {
      id: 'agent-synthetic-1',
      name: 'Mira',
      description: 'A thoughtful partner for everyday work.',
      avatar: 'bot:shape=cat&color=mint&eyes=wide&iris=black&hat=none&glasses=none',
      visibility: 'private',
      createdBy: 'owner-synthetic',
      canManage: true,
      role: 'developer',
      instructions: null,
      viewers: null,
      archived: false,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
    entering: false,
    onOpenThread: fn(),
    onOpenArtifact: fn(),
  },
  render: (args) => <Live {...args} />,
  beforeEach: ({ args }) => {
    gateways += 1;
    args.gatewayUrl = `http://files-${gateways}.test`;
    gateway = mockThreads([message(1, 'member', 'Hi'), message(2, 'agent', 'Hello.')]);
    mocked(saveFile).mockImplementation(async (name) => name);
  },
} satisfies Meta<typeof AgentHome>;

export default meta;
type Story = StoryObj<typeof meta>;

const field = () => screen.findByRole('textbox', { name: 'Message Mira' });
const notes = () => new File(['# Notes'], 'notes.md', { type: 'text/markdown' });
const pick = async (...files: File[]) => {
  await field();
  await userEvent.upload(screen.getByTestId('file-picker'), files);
};
const waiting = () => screen.findByRole('list', { name: 'Attached files' });
/** What a browser carries files in cannot be made by a page in every one of them. */
const give = (target: Element, type: string, files: File[]) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const carried = { files, types: files.length > 0 ? ['Files'] : ['text/plain'], dropEffect: '' };
  Object.defineProperty(event, 'clipboardData', { value: carried });
  Object.defineProperty(event, 'dataTransfer', { value: carried });
  target.dispatchEvent(event);
};
const sendButton = () => screen.getByRole('button', { name: 'Send message' });

export const Attaches: Story = {
  play: async ({ args }) => {
    await pick(picture(), notes());
    const list = await waiting();
    await expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await userEvent.type(await field(), 'What is this?{Enter}');
    await waitFor(() => expect(gateway.api.postMessage).toHaveBeenCalledOnce());
    const [url, thread, text, , agent, ids] = mocked(gateway.api.postMessage).mock.calls[0] ?? [];
    await expect([url, thread, text, agent]).toEqual([
      args.gatewayUrl,
      THREAD,
      'What is this?',
      'agent-synthetic-1',
    ]);
    await expect([...(ids ?? [])].sort()).toEqual(['att-1', 'att-2']);
    // Sent, they are in the message and no longer where it is written.
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull());
    await expect(await screen.findByRole('img', { name: 'shot.png' })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Download notes.md' }));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith('notes.md', expect.any(Blob)));
  },
};

/** A message may be nothing but its files. */
export const OnlyFiles: Story = {
  play: async () => {
    await pick(notes());
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await userEvent.click(sendButton());
    await waitFor(() => expect(gateway.api.postMessage).toHaveBeenCalledOnce());
    await expect(mocked(gateway.api.postMessage).mock.calls[0]?.[2]).toBe('');
    await expect(await screen.findByRole('button', { name: 'Download notes.md' })).toBeVisible();
  },
};

/** Not before the gateway has them all. */
export const WaitsForThem: Story = {
  play: async () => {
    let arrive = () => {};
    const sent = mocked(gateway.api.sendFile).getMockImplementation();
    mocked(gateway.api.sendFile).mockImplementation(async (...given) => {
      await new Promise<void>((go) => {
        arrive = go;
      });
      if (!sent) throw new Error('there is no gateway');
      return sent(...given);
    });
    await pick(notes());
    await expect(within(await waiting()).getByText('Sending…')).toBeVisible();
    await userEvent.type(await field(), 'Look{Enter}');
    await expect(gateway.api.postMessage).not.toHaveBeenCalled();
    await expect(await field()).toHaveValue('Look');
    await expect(sendButton()).toBeDisabled();
    arrive();
    await waitFor(() => expect(sendButton()).toBeEnabled());
  },
};

export const TakenBack: Story = {
  play: async ({ args }) => {
    await pick(notes());
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Remove notes.md' }));
    await waitFor(() => expect(sendButton()).toBeDisabled());
    await expect(gateway.api.dropFile).toHaveBeenCalledWith(args.gatewayUrl, THREAD, 'att-1');
  },
};

/** What cannot be sent is said, and does not hold the message. */
export const CannotBeSent: Story = {
  play: async () => {
    mocked(gateway.api.sendFile).mockRejectedValueOnce(new Error('The gateway is away.'));
    await pick(notes());
    await expect(await screen.findByText('notes.md: The gateway is away.')).toBeInTheDocument();
    const large = new File(['x'], 'film.mov');
    Object.defineProperty(large, 'size', { value: 26 * 1024 * 1024 });
    await pick(large);
    await expect(await screen.findByText('film.mov is over 25 MB.')).toBeInTheDocument();
    await expect(gateway.api.sendFile).toHaveBeenCalledOnce();
    await pick(...Array.from({ length: 11 }, (_, at) => new File(['x'], `${at}.txt`)));
    await expect(await screen.findByText('A message has at most 10 files.')).toBeInTheDocument();
    await waitFor(async () =>
      expect(within(await waiting()).getAllByRole('listitem')).toHaveLength(10),
    );
  },
};

/** Sent again after a failure, it is the same message with the same files. */
export const SentAgain: Story = {
  play: async () => {
    mocked(gateway.api.postMessage).mockRejectedValueOnce(new Error('The gateway is away.'));
    await pick(notes());
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await userEvent.type(await field(), 'Look{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Send again' }));
    await waitFor(() => expect(gateway.api.postMessage).toHaveBeenCalledTimes(2));
    const [first, again] = mocked(gateway.api.postMessage).mock.calls;
    await expect([again?.[3], again?.[5]]).toEqual([first?.[3], ['att-1']]);
  },
};

export const PastedAndDropped: Story = {
  play: async () => {
    const box = await field();
    give(box, 'paste', [picture()]);
    await expect(await screen.findByText('shot.png')).toBeInTheDocument();
    const log = screen.getByRole('log');
    give(log, 'dragenter', [notes()]);
    await expect(await screen.findByText('Drop to send to Mira')).toBeInTheDocument();
    give(log, 'drop', [notes()]);
    await waitFor(() => expect(screen.queryByText('Drop to send to Mira')).toBeNull());
    await waitFor(async () =>
      expect(within(await waiting()).getAllByRole('listitem')).toHaveLength(2),
    );
  },
};

/** Text that is dragged is not a file. */
export const TextIsNotDropped: Story = {
  play: async () => {
    await field();
    give(screen.getByRole('log'), 'dragenter', []);
    await expect(screen.queryByText('Drop to send to Mira')).toBeNull();
  },
};

/** A model that reads no images is said to, before it is sent one. */
export const ModelReadsNoImages: Story = {
  beforeEach: () => {
    const blind = account('Model A');
    blind.models = blind.models.map((model) => ({ ...model, inputModalities: ['text'] }));
    mocked(gateway.api.listModels).mockResolvedValue({ accounts: [blind] });
  },
  play: async () => {
    await pick(notes());
    await waitFor(() => expect(sendButton()).toBeEnabled());
    await expect(screen.queryByRole('note')).toBeNull();
    await pick(picture());
    await expect(await screen.findByRole('note')).toHaveTextContent('Model A does not read images');
    await waitFor(() => expect(sendButton()).toBeEnabled());
  },
};

const held = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    type: 'file' as const,
    id: `att-${at + 1}`,
    ...(at % 2 === 0
      ? { name: 'site.zip', size: 4_200_000, mime: 'application/zip', kind: 'other' }
      : { name: 'shot.png', size: 481_000, mime: 'image/png', kind: 'image' }),
  }));
const box = (element: Element) => element.getBoundingClientRect();
const more = () => screen.getByRole('button', { name: 'More about this message' });
const tiles = async (count: number) => {
  await waitFor(() => expect(screen.getAllByRole('img', { name: 'shot.png' })).not.toHaveLength(0));
  const found = screen.getAllByRole('button', { name: /^Download/ });
  await expect(found).toHaveLength(count);
  return found.map(box);
};

/** All are of one size, and what can be done to them is on one of them: nothing floats beside. */
export const InTheConversation: Story = {
  beforeEach: () => {
    gateway = mockThreads(
      [message(1, 'member', '', { parts: held(2) }), message(2, 'agent', 'I see both.')],
      [run('done')],
    );
  },
  play: async () => {
    const [first, second] = await tiles(2);
    await expect([first?.width, first?.height, first?.top]).toEqual([
      second?.width,
      second?.height,
      second?.top,
    ]);
    const menu = box(more());
    await expect(menu.left).toBeGreaterThan(second?.left ?? Number.POSITIVE_INFINITY);
    await expect(menu.right).toBeLessThan(second?.right ?? 0);
    await expect(menu.top).toBeGreaterThan(second?.top ?? Number.POSITIVE_INFINITY);
    await expect(menu.bottom).toBeLessThan(second?.bottom ?? 0);
    // One that is only its files is not written again, and is deleted with them.
    await userEvent.click(more());
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeVisible());
    await expect(screen.queryByRole('menuitem', { name: 'Edit' })).toBeNull();
  },
};

/** In as many lines as they take, each ends where what the person says does. */
export const ManyInTheConversation: Story = {
  beforeEach: () => {
    gateway = mockThreads(
      [message(1, 'member', '', { parts: held(7) }), message(2, 'agent', 'I see them all.')],
      [run('done')],
    );
  },
  play: async () => {
    const all = await tiles(7);
    await expect(new Set(all.map(({ width, height }) => `${width}x${height}`)).size).toBe(1);
    const tops = [...new Set(all.map(({ top }) => top))];
    await expect(tops.length).toBeGreaterThan(1);
    const ends = tops.map((line) =>
      Math.max(...all.filter(({ top }) => top === line).map(({ right }) => right)),
    );
    await expect(new Set(ends).size).toBe(1);
    // It is on the last one of the first line.
    const menu = box(more());
    const last = all.find(({ top, right }) => top === all[0]?.top && right === ends[0]);
    await expect(menu.left).toBeGreaterThan(last?.left ?? Number.POSITIVE_INFINITY);
    await expect(menu.bottom).toBeLessThan(last?.bottom ?? 0);
  },
};

/** With something said, it is on the line of that, as in a message with no files. */
export const WithWords: Story = {
  beforeEach: () => {
    const parts = [...held(2), { type: 'text' as const, text: 'What do you make of these?' }];
    gateway = mockThreads(
      [message(1, 'member', '', { parts }), message(2, 'agent', 'I see both.')],
      [run('done')],
    );
  },
  play: async () => {
    const [, second] = await tiles(2);
    const words = box(screen.getByText('What do you make of these?'));
    const menu = box(more());
    const middle = ({ top, height }: DOMRect) => top + height / 2;
    await expect(Math.abs(middle(menu) - middle(words))).toBeLessThan(1);
    await expect(menu.right).toBeLessThanOrEqual(words.left);
    await expect(words.right).toBe(second?.right);
    await expect(words.top).toBeGreaterThan(second?.bottom ?? Number.POSITIVE_INFINITY);
  },
};

/** One image by itself is as it is. */
export const OneImage: Story = {
  beforeEach: () => {
    gateway = mockThreads(
      [message(1, 'member', '', { parts: held(2).slice(1) }), message(2, 'agent', 'A sunset.')],
      [run('done')],
    );
  },
  play: async () => {
    const [image] = await tiles(1);
    await waitFor(() => expect(image?.width).toBeGreaterThan(176));
    await expect(box(more()).right).toBeLessThan(image?.right ?? 0);
  },
};

/** An image larger than a model is sent is made smaller; a small one is left as it is. */
export const LargeImages: Story = {
  play: async () => {
    await expect(sizeText(999)).toBe('999 bytes');
    await expect(sizeText(1500)).toBe('1.5 KB');
    const small = picture();
    await expect((await prepared(small)).file).toBe(small);
    const canvas = document.createElement('canvas');
    canvas.width = 4000;
    canvas.height = 1000;
    canvas.getContext('2d')?.fillRect(0, 0, 4000, 1000);
    const blob = await new Promise<Blob | null>((done) => {
      canvas.toBlob(done, 'image/jpeg');
    });
    const large = new File([blob as Blob], 'wide.jpeg', { type: 'image/jpeg' });
    const { file, thumb } = await prepared(large);
    const image = await createImageBitmap(file);
    await expect([image.width, image.height, file.name]).toEqual([2000, 500, 'wide.jpg']);
    await expect(thumb).toMatch(/^data:image\/png/);
    // What says it is an image and is not goes as it came.
    const not = new File(['x'], 'x.png', { type: 'image/png' });
    await expect(await prepared(not)).toEqual({ file: not, thumb: null });
  },
};
