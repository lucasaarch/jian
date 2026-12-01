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

/** One that is only its files is not written again, and is deleted with them. */
export const InTheConversation: Story = {
  beforeEach: () => {
    const file = { type: 'file' as const, mime: 'application/zip', kind: 'other' };
    const parts = [
      { ...file, id: 'att-8', name: 'site.zip', size: 4_200_000 },
      { ...file, id: 'att-9', name: 'shot.png', size: 70, mime: 'image/png', kind: 'image' },
    ];
    gateway = mockThreads(
      [message(1, 'member', '', { parts }), message(2, 'agent', 'I see a picture and an archive.')],
      [run('done')],
    );
  },
  play: async () => {
    await expect(await screen.findByText('4.2 MB')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'More about this message' }));
    await waitFor(() => expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeVisible());
    await expect(screen.queryByRole('menuitem', { name: 'Edit' })).toBeNull();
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
