import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Platform } from '../hooks/useTauri';
import { mockTauri, mockWeb } from '../storybook/tauri';
import { TauriWindowControls } from './TauriWindowControls';
import { Toolbar } from './Toolbar';

function ToolbarPreview({ showMacTrafficLights = false }: { showMacTrafficLights?: boolean }) {
  return (
    <div className="relative min-h-screen bg-canvas text-ink">
      <Toolbar />
      <div className="absolute top-0 right-0 flex h-11 items-center pr-4">
        <TauriWindowControls />
      </div>
      {showMacTrafficLights ? (
        <div
          aria-label="Illustration of native macOS traffic lights"
          className="pointer-events-none absolute left-4 top-3.5 z-20 flex gap-2"
          role="img"
        >
          <span className="size-3 rounded-full bg-red-500" />
          <span className="size-3 rounded-full bg-amber-400" />
          <span className="size-3 rounded-full bg-green-500" />
        </div>
      ) : null}
      {showMacTrafficLights ? (
        <p className="px-5 py-4 text-sm text-muted">
          Traffic lights are native macOS window controls; this preview only illustrates their
          reserved space.
        </p>
      ) : null}
    </div>
  );
}

const meta = {
  title: 'Components/Toolbar',
  component: Toolbar,
  parameters: {
    layout: 'fullscreen',
  },
} satisfies Meta<typeof Toolbar>;

export default meta;

type Story = StoryObj<typeof meta>;

function platformStory(
  platform: Platform | 'web',
  options: { initiallyMaximized?: boolean; showMacTrafficLights?: boolean } = {},
) {
  return {
    beforeEach: () => {
      if (platform === 'web') {
        mockWeb();
      } else {
        mockTauri(platform, options.initiallyMaximized);
      }
    },
    render: () => <ToolbarPreview {...options} />,
  } satisfies Story;
}

export const Web: Story = {
  ...platformStory('web'),
};

export const MacOS: Story = {
  ...platformStory('macos', { showMacTrafficLights: true }),
};

export const WindowsRestored: Story = {
  ...platformStory('windows'),
};

export const WindowsMaximized: Story = {
  ...platformStory('windows', { initiallyMaximized: true }),
};

export const Linux: Story = {
  ...platformStory('linux'),
};
