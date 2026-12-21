import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, waitFor } from 'storybook/test';
import previewImageUrl from '../../assets/plugin-logos/examples-background.jpg?url';
import type { MessageModelControls } from '../../hooks/chat/useAgentConversation';
import { addAttachments, type DraftAttachment } from '../../lib/chat/attachments';
import type { ConversationModel } from '../../queries/chat-models';
import { Composer } from './Composer';

const model: ConversationModel = {
  key: 'personal:gpt-6-luna',
  accountId: 'personal',
  accountLabel: 'Personal account',
  provider: 'openai',
  modelId: 'gpt-6-luna',
  label: 'GPT-6-Luna',
  reasoningEfforts: ['low', 'medium'],
  fast: true,
};
const secondModel: ConversationModel = {
  ...model,
  key: 'personal:gpt-6-sol',
  modelId: 'gpt-6-sol',
  label: 'GPT-6-Sol',
};
const commandControls = {
  models: [model, secondModel],
  model,
  efforts: ['low', 'medium'],
  reasoningEffort: 'low',
  selectModel: fn(),
  selectEffort: fn(),
  fast: false,
  setFast: fn(),
} satisfies Pick<
  MessageModelControls,
  | 'models'
  | 'model'
  | 'efforts'
  | 'reasoningEffort'
  | 'selectModel'
  | 'selectEffort'
  | 'fast'
  | 'setFast'
>;

const meta = {
  title: 'Components/Composer',
  component: Composer,
  args: {
    agentName: 'Nora',
    value: '',
    canSend: true,
    working: false,
    canStop: false,
    onChange: fn(),
    onSend: fn(),
    onStop: fn(),
  },
  render: function Example(args) {
    const [value, setValue] = useState(args.value);
    const [files, setFiles] = useState<DraftAttachment[]>([]);
    return (
      <div className="w-lg max-w-[calc(100vw-3rem)] bg-canvas">
        <Composer
          {...args}
          value={value}
          files={files}
          onAttach={(incoming) =>
            setFiles((current) => addAttachments(current, incoming).attachments)
          }
          onRemoveFile={(id) => setFiles((current) => current.filter((file) => file.id !== id))}
          onChange={(text) => {
            setValue(text);
            args.onChange(text);
          }}
        />
      </div>
    );
  },
} satisfies Meta<typeof Composer>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Writing: Story = {
  play: async ({ args, canvas, userEvent }) => {
    const field = canvas.getByRole('textbox', { name: 'Message Nora' });
    const send = canvas.getByRole('button', { name: 'Send message' });

    await expect(send).toBeDisabled();
    await userEvent.type(field, 'First line{Shift>}{Enter}{/Shift}Second line');
    await expect(args.onSend).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    await expect(args.onSend).toHaveBeenCalledOnce();
    await expect(args.onSend).toHaveBeenCalledWith('First line\nSecond line');
  },
};

export const CompactCommand: Story = {
  play: async ({ args, canvas, userEvent }) => {
    const field = canvas.getByRole('textbox', { name: 'Message Nora' });
    await userEvent.type(field, '/comp');
    await waitFor(() =>
      expect(canvas.getByRole('listbox', { name: 'Composer commands and skills' })).toBeVisible(),
    );
    await userEvent.tab();
    await waitFor(() => {
      expect(field).toHaveValue('/compact ');
      expect(field).toHaveFocus();
      expect((field as HTMLTextAreaElement).selectionStart).toBe('/compact '.length);
    });
    await userEvent.keyboard('{End}');
    await userEvent.type(field, 'foca no contexto', { skipClick: true });
    await expect(field).toHaveValue('/compact foca no contexto');
    await userEvent.keyboard('{Enter}');
    await expect(args.onSend).toHaveBeenCalledWith('/compact foca no contexto', 'compact');
  },
};

export const UnconfirmedCommandIsPlainText: Story = {
  play: async ({ args, canvas, userEvent }) => {
    const field = canvas.getByRole('textbox', { name: 'Message Nora' });
    await userEvent.type(field, '/compact');
    await userEvent.keyboard('{Enter}');
    await expect(args.onSend).toHaveBeenCalledWith('/compact');
  },
};

export const InteractiveCommands: Story = {
  args: { commandControls },
  play: async ({ args, canvas, userEvent }) => {
    const field = canvas.getByRole('textbox', { name: 'Message Nora' });
    await userEvent.type(field, '/model');
    await userEvent.tab();
    await waitFor(() => expect(canvas.getByRole('listbox')).toBeVisible());
    await userEvent.type(field, 'sol');
    await expect(canvas.getByRole('option', { name: /GPT-6-Sol/ })).toBeVisible();
    await expect(canvas.queryByRole('option', { name: /GPT-6-Luna/ })).not.toBeInTheDocument();
    await userEvent.tab();
    await expect(commandControls.selectModel).toHaveBeenCalledWith(secondModel.key);
    await expect(field).toHaveValue('');

    await userEvent.type(field, '/model');
    await userEvent.tab();
    await userEvent.type(field, 'no-match');
    await userEvent.keyboard('{Enter}');
    await expect(args.onSend).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    await expect(field).toHaveValue('');

    await userEvent.type(field, '/effort');
    await userEvent.tab();
    await userEvent.type(field, 'med');
    await expect(canvas.getByRole('option', { name: /Medium/ })).toBeVisible();
    await userEvent.tab();
    await expect(commandControls.selectEffort).toHaveBeenCalledWith('medium');

    await userEvent.type(field, '/fast');
    await userEvent.tab();
    await expect(commandControls.setFast).toHaveBeenCalledWith(true);
    await expect(args.onSend).not.toHaveBeenCalled();
  },
};

export const Working: Story = {
  args: { working: true, canStop: true, onStop: fn() },
  play: async ({ args, canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Stop Nora' }));
    await expect(args.onStop).toHaveBeenCalledOnce();
  },
};

export const Steering: Story = {
  args: {
    working: true,
    canStop: true,
    submitWhileWorking: true,
    steering: true,
    onSend: fn(),
    onStop: fn(),
  },
  play: async ({ args, canvas, userEvent }) => {
    const field = canvas.getByRole('textbox', { name: 'Message Nora' });
    await expect(canvas.queryByRole('button', { name: 'Steer turn' })).not.toBeInTheDocument();
    await userEvent.type(field, 'Check the updated schedule');
    await expect(canvas.queryByRole('button', { name: 'Stop Nora' })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Steer turn' }));
    await expect(args.onSend).toHaveBeenCalledWith('Check the updated schedule');
    await expect(args.onStop).not.toHaveBeenCalled();
    await userEvent.clear(field);
    await userEvent.click(canvas.getByRole('button', { name: 'Stop Nora' }));
    await expect(args.onStop).toHaveBeenCalled();
  },
};

export const FocusNewChat: Story = {
  render: function Example(args) {
    const [request, setRequest] = useState(0);
    return (
      <>
        <button type="button" onClick={() => setRequest((current) => current + 1)}>
          New chat
        </button>
        <Composer {...args} focusRequest={request} />
      </>
    );
  },
  play: async ({ canvas, userEvent }) => {
    const newChat = canvas.getByRole('button', { name: 'New chat' });
    const field = canvas.getByRole('textbox', { name: 'Message Nora' });
    await userEvent.click(newChat);
    await expect(field).toHaveFocus();
    await userEvent.click(newChat);
    await expect(field).toHaveFocus();
  },
};

export const Attachments: Story = {
  args: { onSend: fn() },
  play: async ({ args, canvas, userEvent }) => {
    const picker = canvas.getByLabelText('Files to attach');
    const file = new File(['Notes for this conversation'], 'notes.txt', { type: 'text/plain' });
    await userEvent.upload(picker, file);
    await expect(canvas.getByText('notes.txt')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Remove notes.txt' }));
    await expect(canvas.queryByText('notes.txt')).not.toBeInTheDocument();
    await userEvent.upload(picker, file);
    await userEvent.click(canvas.getByRole('button', { name: 'Send message' }));
    await expect(args.onSend).toHaveBeenCalledWith('');
  },
};

export const ImageAttachmentPreview: Story = {
  loaders: [
    async () => {
      const response = await fetch(previewImageUrl);
      return {
        previewImage: new File([await response.blob()], 'image.jpg', { type: 'image/jpeg' }),
      };
    },
  ],
  render: (args, { loaded }) => (
    <div className="w-lg max-w-[calc(100vw-3rem)] bg-canvas">
      <Composer
        {...args}
        files={[{ id: 'image-preview', file: loaded.previewImage }]}
        onRemoveFile={args.onRemoveFile ?? fn()}
      />
    </div>
  ),
};
