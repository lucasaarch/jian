import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fireEvent, screen, waitFor, within } from 'storybook/test';
import { GATEWAY_CACHE_HEADER } from '../../../shared/gateway-cache';
import { availableEfforts } from '../../lib/chat/effort';
import type { ConversationModel } from '../../queries/chat-models';
import { Shell } from '../shell/Shell';
import { AgentPage } from './AgentPage';
import { ComposerControls } from './ComposerControls';

const gatewayId = 'model-picker-fixture';
const agent = { id: 'model-picker-agent', name: 'Mira', avatar: null };

function ModelPickerExample() {
  return (
    <div className="h-dvh bg-canvas text-ink">
      <Shell>
        <AgentPage
          gatewayId={gatewayId}
          agent={agent}
          conversationId={null}
          composerFocus={1}
          onOpenConversation={() => {}}
        />
      </Shell>
    </div>
  );
}

const meta = {
  title: 'Components/Model picker',
  component: ModelPickerExample,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ModelPickerExample>;

export default meta;

const compactModel: ConversationModel = {
  key: 'openai:gpt-6-luna',
  accountId: 'openai-account',
  accountLabel: 'OpenAI',
  label: 'GPT-6-Luna',
  modelId: 'gpt-6-luna',
  provider: 'openai',
  reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  fast: true,
};
const compactEfforts = availableEfforts(compactModel.reasoningEfforts);

type CompactEffort = (typeof compactEfforts)[number];

function CompactSettingsExample() {
  const [effort, setEffort] = useState<CompactEffort>('xhigh');
  const [fast, setFast] = useState(false);

  return (
    <div className="flex min-h-dvh items-end justify-center bg-canvas p-12 text-ink">
      <ComposerControls
        models={[compactModel]}
        model={compactModel}
        findingModels={false}
        selectModel={() => {}}
        efforts={compactEfforts}
        reasoningEffort={effort}
        selectEffort={(value) => {
          const next = compactEfforts.find((option) => option === value);
          if (next) setEffort(next);
        }}
        fast={fast}
        setFast={setFast}
        contextTokens={undefined}
        protection="full"
        protectionDisabled={false}
        onProtection={() => {}}
      />
    </div>
  );
}

let finishAccountRefresh: () => void;
let finishCodex: () => void;

export const CachedModelsWhileCodexLoads: StoryObj<typeof meta> = {
  beforeEach: () => {
    const originalFetch = window.fetch;
    const prefix = `/gateways/${gatewayId}/v1`;
    const accountRefresh = new Promise<void>((resolve) => {
      finishAccountRefresh = resolve;
    });
    const codex = new Promise<void>((resolve) => {
      finishCodex = resolve;
    });
    const accounts = [
      { id: 'codex', label: 'Codex', provider: 'openai', mode: 'subscription', active: true },
      { id: 'gemini', label: 'Gemini', provider: 'google', mode: 'api', active: true },
    ];
    const defaults = {
      conversationModel: null,
      webSearchProvider: null,
      liveVoice: null,
      audioAccountId: null,
      imageGenerationModel: null,
      speech: null,
    };
    window.fetch = async (input, init) => {
      const request = input instanceof Request ? input : new Request(input, init);
      const url = new URL(request.url);
      if (!url.pathname.startsWith(prefix)) return originalFetch(input, init);
      switch (url.pathname.slice(prefix.length)) {
        case '/providers':
          if (request.headers.get(GATEWAY_CACHE_HEADER) !== 'read') await accountRefresh;
          return Response.json(accounts);
        case '/llm/models':
          if (url.searchParams.get('accountId') === 'codex') {
            await codex;
            return Response.json([{ id: 'codex-test', displayName: 'Codex Test Model' }]);
          }
          return Response.json([
            {
              id: 'gemini-test',
              displayName: 'Gemini Test Model',
              reasoningEfforts: ['low', 'medium', 'high'],
              fast: true,
            },
          ]);
        case `/agents/${agent.id}/defaults`:
          return Response.json({ inherited: defaults, overrides: {}, effective: defaults });
        default:
          return Response.json([]);
      }
    };
    return () => {
      finishAccountRefresh();
      finishCodex();
      window.fetch = originalFetch;
    };
  },
  play: async ({ userEvent }) => {
    await userEvent.click(
      await screen.findByRole('button', { name: 'Model settings: Choose a model' }),
    );
    await userEvent.click(await screen.findByRole('combobox', { name: 'Model: Choose a model' }));
    await expect(
      await screen.findByRole('option', { name: /Gemini Test Model/ }),
    ).toBeInTheDocument();
    await expect(screen.queryByRole('option', { name: /Codex Test Model/ })).toBeNull();
    await userEvent.click(screen.getByRole('option', { name: /Gemini Test Model/ }));
    const selected = await screen.findByRole('combobox', { name: 'Model: Gemini Test Model' });
    const fastMode = await screen.findByRole('button', { name: 'Fast mode' });
    await expect(fastMode).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(fastMode);
    await expect(fastMode).toHaveAttribute('aria-pressed', 'true');
    const effortSlider = await screen.findByRole('slider', { name: 'Reasoning effort' });
    await expect(effortSlider).toHaveAttribute('aria-valuetext', 'Low');
    fireEvent.change(effortSlider, { target: { value: '1' } });
    await expect(effortSlider).toHaveAttribute('aria-valuetext', 'Medium');
    finishAccountRefresh();
    finishCodex();
    await userEvent.click(selected);
    await expect(
      await screen.findByRole('option', { name: /Codex Test Model/ }),
    ).toBeInTheDocument();
    await expect(selected).toHaveAccessibleName('Model: Gemini Test Model');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('listbox', { hidden: true })).not.toBeInTheDocument();
    });
  },
};

export const CompactSettings: StoryObj = {
  render: () => <CompactSettingsExample />,
  parameters: { layout: 'fullscreen' },
};

export const Protection: StoryObj<typeof meta> = {
  beforeEach: CachedModelsWhileCodexLoads.beforeEach,
  play: async ({ userEvent }) => {
    const composer = within(screen.getByRole('region', { name: 'Conversation composer' }));
    await userEvent.click(composer.getByRole('button', { name: 'Protection: Auto' }));
    const menu = await screen.findByRole('menu');
    await expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2);
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: 'Full Access' }));
    await expect(composer.getByRole('button', { name: 'Protection: Full Access' })).toBeEnabled();
    await waitFor(() => expect(menu).not.toBeInTheDocument());
  },
};
