import type { Meta, StoryObj } from '@storybook/react-vite';
import { SelectField } from './SelectField';

const meta = {
  title: 'Components/Fields/Select',
  component: SelectField,
  args: {
    label: 'Provider',
    defaultValue: 'anthropic',
    children: (
      <>
        <option value="anthropic">Anthropic</option>
        <option value="openai">OpenAI</option>
        <option value="google">Google</option>
      </>
    ),
  },
  decorators: [
    (Story) => (
      <div className="w-80 p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SelectField>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithHint: Story = {
  args: {
    hint: 'Choose the provider that hosts your model.',
  },
};

export const Disabled: Story = {
  args: {
    disabled: true,
  },
};
