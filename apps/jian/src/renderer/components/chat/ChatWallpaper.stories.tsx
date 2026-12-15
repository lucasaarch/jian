import type { Meta, StoryObj } from '@storybook/react-vite';
import { House } from 'lucide-react';
import { useState } from 'react';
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

function WallpaperPreview({
  inConversation = true,
}: {
  inConversation?: boolean;
  showWallpaper?: boolean;
}) {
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
        setScroller={() => {}}
        setContent={() => {}}
      />
      <div className="relative mx-auto w-full max-w-3xl shrink-0 px-5 pb-5">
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
  tags: ['!test'],
  parameters: { layout: 'fullscreen' },
  beforeEach: ({ args }) => {
    const { selected } = useWallpaperStore.getState();
    useWallpaperStore.setState({
      selected: args.showWallpaper === false ? 'none' : 'event-horizon',
    });
    return () => useWallpaperStore.setState({ selected });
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

export const NoWallpaper: StoryObj<typeof meta> = {
  args: { showWallpaper: false },
};
