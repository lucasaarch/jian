import type { Meta, StoryObj } from '@storybook/react-vite';
import { House } from 'lucide-react';
import { useState } from 'react';
import { expect, waitFor } from 'storybook/test';
import { useHeight } from '../../hooks/chat/useHeight';
import type { ConversationRow } from '../../lib/chat/turnRows';
import { useWallpaperStore } from '../../stores/wallpaperStore';
import { Shell } from '../shell/Shell';
import { Rail, Sidebar } from '../shell/slots';
import { WallpaperSurface } from '../ui/WallpaperSurface';
import { Composer } from './Composer';
import { ConversationBody } from './ConversationBody';

const agent = { name: 'Mira', avatar: null };
const messages: ConversationRow[] = [
  {
    id: 'request',
    role: 'user',
    text: 'Give me three ideas for a quiet weekend.',
  },
  {
    id: 'reply',
    role: 'assistant',
    text: [
      'Here are a few ways to slow down.',
      '',
      '- **Take an early walk.** Pick a route you know and leave your phone in your pocket.',
      '- **Make something with your hands.** Try a sketch, a loaf of bread, or a small repair.',
      '- **Spend an hour reading.** Find a comfortable spot and make a cup of something warm.',
    ].join('\n'),
  },
];

function WallpaperPreview({ inConversation = true }: { inConversation?: boolean }) {
  return (
    <WallpaperSurface>
      <Shell contentVeil={false}>
        <Rail>
          <House size={18} className="mt-2 text-muted" aria-hidden="true" />
        </Rail>
        <Sidebar>
          <p className="p-3 text-muted">Agents</p>
          <p className="px-3">{agent.name}</p>
        </Sidebar>
        <WallpaperChat inConversation={inConversation} />
      </Shell>
    </WallpaperSurface>
  );
}

function WallpaperChat({ inConversation }: { inConversation: boolean }) {
  const [draft, setDraft] = useState('');
  const [footer, setFooter] = useState<HTMLDivElement | null>(null);
  const footerHeight = useHeight(footer);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col [--composer-gap:1.375rem]">
      <ConversationBody
        agent={agent}
        gatewayId="wallpaper-preview"
        inConversation={inConversation}
        loading={false}
        messages={messages}
        activityStatus=""
        historyError={null}
        onRetry={() => {}}
        footerHeight={footerHeight}
        setScroller={() => {}}
        setContent={() => {}}
      />
      <div
        ref={setFooter}
        className={`mx-auto w-full max-w-3xl px-5 pb-5 ${inConversation ? 'absolute inset-x-0 bottom-0' : ''}`}
      >
        <Composer
          agentName={agent.name}
          value={draft}
          onChange={setDraft}
          canSend
          working={false}
          canStop={false}
          onSend={() => setDraft('')}
          onStop={() => {}}
        />
      </div>
    </div>
  );
}

const meta = {
  title: 'Components/Chat Wallpaper',
  component: WallpaperPreview,
  parameters: { layout: 'fullscreen' },
  beforeEach: () => {
    const { selected } = useWallpaperStore.getState();
    useWallpaperStore.setState({ selected: 'event-horizon' });
    return () => useWallpaperStore.setState({ selected });
  },
  play: async ({ args, canvas, canvasElement }) => {
    const background = canvasElement.querySelector('[data-wallpaper-image]');
    if (!background) throw new Error('Chat wallpaper was not rendered');
    const backgroundImage = getComputedStyle(background).backgroundImage;
    const image = new Image();
    image.src = backgroundImage.slice(5, -2);
    await image.decode();
    await expect(image.naturalWidth).toBe(3840);
    await expect(image.naturalHeight).toBe(2160);
    await expect(
      getComputedStyle(canvas.getByRole('region', { name: 'Content' })).backdropFilter,
    ).toBe('none');
    if (args.inConversation === false) {
      const introduction = canvas.getByRole('region', { name: 'Agent introduction' });
      await waitFor(() => expect(introduction).toHaveStyle({ opacity: '1' }));
      await expect(canvas.getByRole('img', { name: 'Mira' })).toBeVisible();
      await expect(canvas.queryByRole('heading', { name: 'Mira' })).not.toBeInTheDocument();
    } else {
      const log = canvas.getByRole('log', { name: 'Conversation' });
      await waitFor(() => expect(log.closest('.under-toolbar')).toHaveStyle({ opacity: '1' }));
      await expect(canvas.getByText('Take an early walk.')).toBeVisible();
      await expect(canvas.queryByRole('img', { name: 'Mira' })).not.toBeInTheDocument();
    }
    await expect(canvas.getByRole('textbox', { name: 'Message Mira' })).toBeVisible();
  },
} satisfies Meta<typeof WallpaperPreview>;

export default meta;

export const EventHorizonDark: StoryObj<typeof meta> = {
  globals: { theme: 'dark' },
};

export const EventHorizonLight: StoryObj<typeof meta> = {
  globals: { theme: 'light' },
};

export const NewChat: StoryObj<typeof meta> = {
  globals: { theme: 'dark' },
  args: { inConversation: false },
};
