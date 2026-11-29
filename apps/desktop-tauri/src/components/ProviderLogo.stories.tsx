import type { Meta, StoryObj } from '@storybook/react-vite';
import { ProviderLogo } from './ProviderLogo';

const providers = [
  'anthropic',
  'openai',
  'google',
  'openrouter',
  'groq',
  'xai',
  'ollama',
  'tavily',
  'github',
  'notion',
  'linear',
  'figma',
  'atlassian',
  'stripe',
  'sentry',
  'supabase',
  'vercel',
  'cloudflare',
  'gitlab',
  'jira',
];

const meta = {
  title: 'Components/Provider Logo',
  component: ProviderLogo,
  args: { kind: 'anthropic', size: 28 },
} satisfies Meta<typeof ProviderLogo>;

export default meta;

type Story = StoryObj<typeof meta>;

export const ProviderMarks: Story = {
  render: () => (
    <div className="grid w-full max-w-2xl grid-cols-2 gap-3 text-ink sm:grid-cols-4">
      {providers.map((kind) => (
        <div key={kind} className="flex items-center gap-3 rounded-xl border border-glass-edge p-3">
          <ProviderLogo kind={kind} size={24} />
          <span className="text-sm capitalize">{kind}</span>
        </div>
      ))}
    </div>
  ),
};

export const UnknownProvider: Story = {
  args: { kind: 'unknown-provider' },
};
