import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect } from 'storybook/test';
import { hasPlatformLogo, PlatformLogo } from './PlatformLogo';

const meta = {
  title: 'Components/Platform Logo',
  component: PlatformLogo,
  args: { os: 'macos', size: 32 },
} satisfies Meta<typeof PlatformLogo>;

export default meta;
type Story = StoryObj<typeof meta>;

export const All: Story = {
  render: ({ size }) => (
    <div className="flex gap-6 p-6 text-ink">
      {['macos', 'windows', 'linux'].map((os) => (
        <PlatformLogo key={os} os={os} size={size} />
      ))}
    </div>
  ),
  play: async () => {
    await expect(['macos', 'windows', 'linux'].every(hasPlatformLogo)).toBe(true);
    await expect(hasPlatformLogo('plan9')).toBe(false);
    await expect(hasPlatformLogo(null)).toBe(false);
  },
};
