import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, fn, screen, userEvent } from 'storybook/test';
import { preferredModel } from '../../lib/models';
import { account } from '../../storybook/threads';
import { ModelPicker } from './ModelPicker';

const claude = account('Claude Fable Next', 'Claude Opus Next', 'Claude Opus Old');
const other = {
  ...account('Llama Next'),
  accountId: 'account-2',
  provider: 'ollama',
  mode: 'api',
};
const retiring = {
  ...claude,
  models: claude.models.map((model, index) =>
    index === 2 ? { ...model, lifecycle: 'deprecated' } : model,
  ),
};

const meta = {
  title: 'Components/Chat/Model Picker',
  component: ModelPicker,
  args: {
    accounts: [retiring, other],
    failed: false,
    chosen: {
      accountId: 'account-1',
      model: 'claude-opus-next',
      effort: null,
      fast: false,
      compactAt: null,
    },
    onChoose: fn(),
  },
  decorators: [
    (Story) => (
      <div className="pt-96">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof ModelPicker>;

export default meta;

type Story = StoryObj<typeof meta>;

const open = async (name: string) => {
  await userEvent.click(screen.getByRole('combobox', { name: `Model: ${name}` }));
  await screen.findByRole('combobox', { name: 'Search models' });
};

export const Models: Story = {
  play: async ({ args }) => {
    await open('Claude Opus Next');
    await expect(screen.getAllByRole('option').map(({ textContent }) => textContent)).toEqual([
      'Claude Fable Next',
      'Claude Opus Next',
      'Llama Next',
    ]);
    // A vendor's models are found by its name.
    await userEvent.keyboard('ollama');
    await expect(await screen.findAllByRole('option')).toHaveLength(1);
    await userEvent.click(screen.getByRole('option', { name: 'Llama Next' }));
    await expect(args.onChoose).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'account-2', model: 'llama-next' }),
    );
  },
};

export const RetiringWhileChosen: Story = {
  args: {
    chosen: {
      accountId: 'account-1',
      model: 'claude-opus-old',
      effort: null,
      fast: false,
      compactAt: null,
    },
  },
  play: async () => {
    await open('Claude Opus Old');
    await expect(screen.getAllByRole('option')).toHaveLength(4);
  },
};

export const NoLongerOffered: Story = {
  args: {
    chosen: {
      accountId: 'account-9',
      model: 'left-behind',
      effort: null,
      fast: false,
      compactAt: null,
    },
  },
  play: async () => {
    await open('left-behind');
    await expect(screen.getByText('No longer offered')).toBeInTheDocument();
  },
};

/** One that cannot be used offers nothing here: what is wrong with it is said in settings. */
export const AccountRefused: Story = {
  args: {
    accounts: [{ ...claude, models: [], error: 'the provider refused the credentials' }, other],
    chosen: {
      accountId: 'account-2',
      model: 'llama-next',
      effort: null,
      fast: false,
      compactAt: null,
    },
  },
  play: async () => {
    await open('Llama Next');
    await expect(screen.queryByText(/refused the credentials/)).toBeNull();
  },
};

/** What an agent starts with. */
export const Preferred: Story = {
  play: async () => {
    await expect(preferredModel([other, claude])?.model).toBe('claude-opus-next');
    const gpt = { ...account('GPT 6 Luna', 'GPT 6 Astra'), provider: 'openai' };
    await expect(preferredModel([other, gpt])?.model).toBe('gpt-6-astra');
    await expect(preferredModel([{ ...claude, models: [] }, other])?.model).toBe('llama-next');
    await expect(preferredModel([])).toBeUndefined();
  },
};
