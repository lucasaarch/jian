import type { Meta, StoryObj } from '@storybook/react-vite';
import { InputField } from './InputField';

const meta = {
  title: 'Components/Fields/Input',
  component: InputField,
  args: {
    label: 'Agent name',
    placeholder: 'Mira',
  },
  decorators: [
    (Story) => (
      <div className="w-80 p-6">
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof InputField>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithHint: Story = {
  args: {
    hint: 'This name is visible in your workspace.',
  },
};

export const Invalid: Story = {
  args: {
    error: 'Enter a name to continue.',
    value: '',
  },
};

export const Disabled: Story = {
  args: {
    disabled: true,
    value: 'Mira',
  },
};
