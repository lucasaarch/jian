import type { Meta, StoryObj } from '@storybook/react-vite';
import type { Platform } from '../hooks/useTauri';
import { mockTauri } from '../storybook/tauri';
import { TauriWindowControls } from './TauriWindowControls';

function ControlsPreview({ description }: { description: string }) {
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <div className="flex h-11 items-center gap-4 px-4">
        <span className="mr-auto text-sm font-medium">Desktop window</span>
        <TauriWindowControls />
      </div>
      <main className="px-5 py-4 text-sm text-muted">
        <p>{description}</p>
      </main>
    </div>
  );
}

const meta = {
  title: 'Components/Tauri Window Controls',
  component: TauriWindowControls,
  parameters: {
    layout: 'fullscreen',
  },
} satisfies Meta<typeof TauriWindowControls>;

export default meta;

type Story = StoryObj<typeof meta>;

function platformStory(platform: Platform, description: string, initiallyMaximized = false) {
  return {
    beforeEach: () => {
      mockTauri(platform, initiallyMaximized);
    },
    render: () => <ControlsPreview description={description} />,
  } satisfies Story;
}

export const WindowsRestored: Story = {
  ...platformStory('windows', 'Windows provides minimize, maximize/restore, and close controls.'),
};

export const WindowsMaximized: Story = {
  ...platformStory(
    'windows',
    'The maximize action becomes a restore action while maximized.',
    true,
  ),
};

export const LinuxRestored: Story = {
  ...platformStory('linux', 'Linux provides the same custom window actions as Windows.'),
};

export const MacOSUsesNativeControls: Story = {
  ...platformStory('macos', 'macOS owns its traffic lights; Jian does not render custom controls.'),
};

export const PlatformNotDetected: Story = {
  ...platformStory('unknown', 'Custom controls stay hidden until the desktop platform is known.'),
};
