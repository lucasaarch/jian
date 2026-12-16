import {
  type ImageGenerationSelection,
  supportsImageSelection,
} from '#gateway/core/images/image-models.js';
import { InvalidChatRequestError } from '#gateway/core/llm/complete-chat.js';
import type { ModelSelection } from '#gateway/core/llm/ports.js';
import {
  type LiveVoiceDefault,
  supportsLiveVoice,
} from '#gateway/core/media/live-voice-provider.js';
import {
  groqSpeechVoices,
  type SpeechSelection,
  transcriptionProviders,
} from '#gateway/core/media/speech-selection.js';
import type { ProviderRepository } from '#gateway/core/providers/ports.js';
import type { WebSearch, WebSearchProvider } from '#gateway/core/web-search/web-search.js';

export type DefaultConversationModel = Omit<ModelSelection, 'tenantId' | 'accountId'> & {
  accountId: string;
};

export interface GatewayDefaultsValues {
  conversationModel: DefaultConversationModel | null;
  webSearchProvider: WebSearchProvider | null;
  imageGenerationModel: ImageGenerationSelection | null;
  audioAccountId: string | null;
  speech: SpeechSelection | null;
  liveVoice: LiveVoiceDefault | null;
}

export interface GatewayDefaultsStore {
  read(tenantId: string, agentId?: string): Promise<GatewayDefaultsValues>;
  readAgentOverrides(
    tenantId: string,
    agentId: string,
  ): Promise<Partial<GatewayDefaultsValues> | null>;
  saveAgentOverrides(
    tenantId: string,
    agentId: string,
    overrides: Partial<GatewayDefaultsValues>,
    inherit: (keyof GatewayDefaultsValues)[],
  ): Promise<boolean>;
  update(tenantId: string, changes: Partial<GatewayDefaultsValues>): Promise<GatewayDefaultsValues>;
}

export class InvalidGatewayDefaultError extends Error {}

export class GatewayDefaults {
  constructor(
    private readonly dependencies: {
      gatewayDefaultsStore: GatewayDefaultsStore;
      providerRepository: Pick<ProviderRepository, 'find'>;
      webSearch: Pick<WebSearch, 'status'>;
    },
  ) {}

  read(tenantId: string): Promise<GatewayDefaultsValues> {
    return this.dependencies.gatewayDefaultsStore.read(tenantId);
  }

  async agentDefaults(tenantId: string, agentId: string) {
    const overrides = await this.dependencies.gatewayDefaultsStore.readAgentOverrides(
      tenantId,
      agentId,
    );
    if (!overrides) return null;
    const inherited = await this.read(tenantId);
    return { inherited, overrides, effective: { ...inherited, ...overrides } };
  }

  async saveAgentDefaults(
    tenantId: string,
    agentId: string,
    overrides: Partial<GatewayDefaultsValues>,
    inherit: (keyof GatewayDefaultsValues)[],
  ) {
    const existing = await this.dependencies.gatewayDefaultsStore.readAgentOverrides(
      tenantId,
      agentId,
    );
    if (!existing) return null;
    await this.validate(tenantId, overrides);
    if (
      !(await this.dependencies.gatewayDefaultsStore.saveAgentOverrides(
        tenantId,
        agentId,
        overrides,
        inherit,
      ))
    ) {
      return null;
    }
    return this.agentDefaults(tenantId, agentId);
  }

  async update(tenantId: string, changes: Partial<GatewayDefaultsValues>) {
    await this.validate(tenantId, changes);
    return this.dependencies.gatewayDefaultsStore.update(tenantId, changes);
  }

  private async validate(tenantId: string, changes: Partial<GatewayDefaultsValues>) {
    if (changes.conversationModel && !(await this.isActive(tenantId, changes.conversationModel))) {
      throw new InvalidGatewayDefaultError('Choose a model from an active provider account.');
    }
    if (changes.webSearchProvider) {
      const { providers } = await this.dependencies.webSearch.status(tenantId);
      if (!providers.includes(changes.webSearchProvider)) {
        throw new InvalidGatewayDefaultError(
          'Connect this web search provider before selecting it.',
        );
      }
    }
    if (
      changes.imageGenerationModel &&
      !(await this.isImageSelection(tenantId, changes.imageGenerationModel))
    ) {
      throw new InvalidGatewayDefaultError(
        'Choose a supported image model from an active API account.',
      );
    }
    if (changes.audioAccountId && !(await this.isAudioAccount(tenantId, changes.audioAccountId))) {
      throw new InvalidGatewayDefaultError(
        'Choose an active API account that supports transcription.',
      );
    }
    if (changes.liveVoice && !('disabled' in changes.liveVoice)) {
      const { accountId, provider, voiceId } = changes.liveVoice;
      const account = await this.dependencies.providerRepository.find(tenantId, accountId);
      if (!account?.active || account.mode !== 'api' || account.provider !== provider)
        throw new InvalidGatewayDefaultError(
          'Choose an active OpenAI, xAI, or Google API account for live calls.',
        );
      if (!supportsLiveVoice(provider, voiceId))
        throw new InvalidGatewayDefaultError('Choose an available voice for this live provider.');
    }
    if (changes.speech && !(await this.isSpeechAccount(tenantId, changes.speech))) {
      throw new InvalidGatewayDefaultError(
        'Choose an active API account that supports voice replies.',
      );
    }
    if (
      changes.speech?.provider === 'groq' &&
      !groqSpeechVoices.some(
        ({ id, language }) =>
          id === changes.speech?.voiceId &&
          (!changes.speech.language ||
            changes.speech.language === 'auto' ||
            changes.speech.language === language),
      )
    )
      throw new InvalidGatewayDefaultError('Choose a Groq voice that matches the spoken language.');
  }

  async conversationModel(tenantId: string, agentId?: string): Promise<DefaultConversationModel> {
    const { conversationModel } = await this.dependencies.gatewayDefaultsStore.read(
      tenantId,
      agentId,
    );
    if (!conversationModel) {
      throw new InvalidChatRequestError(
        'Choose a conversation model for this agent or in Settings → Defaults.',
      );
    }
    if (!(await this.isActive(tenantId, conversationModel))) {
      throw new InvalidChatRequestError(
        'The default conversation model needs an active provider account.',
      );
    }
    return conversationModel;
  }

  async isLiveVoiceEnabled(tenantId: string, agentId: string) {
    const { liveVoice } = await this.dependencies.gatewayDefaultsStore.read(tenantId, agentId);
    return !liveVoice || !('disabled' in liveVoice);
  }

  async imageGenerationModel(
    tenantId: string,
    agentId?: string,
  ): Promise<ImageGenerationSelection | undefined> {
    const { imageGenerationModel } = await this.dependencies.gatewayDefaultsStore.read(
      tenantId,
      agentId,
    );
    return imageGenerationModel && (await this.isImageSelection(tenantId, imageGenerationModel))
      ? imageGenerationModel
      : undefined;
  }

  async audioAccount(tenantId: string, agentId?: string): Promise<string | undefined> {
    const { audioAccountId } = await this.dependencies.gatewayDefaultsStore.read(tenantId, agentId);
    return audioAccountId && (await this.isAudioAccount(tenantId, audioAccountId))
      ? audioAccountId
      : undefined;
  }

  async speech(tenantId: string, agentId?: string): Promise<SpeechSelection | undefined> {
    const { speech } = await this.dependencies.gatewayDefaultsStore.read(tenantId, agentId);
    return speech && (await this.isSpeechAccount(tenantId, speech)) ? speech : undefined;
  }

  private async isSpeechAccount(tenantId: string, selection: SpeechSelection) {
    const account = await this.dependencies.providerRepository.find(tenantId, selection.accountId);
    return (
      account?.active === true && account.mode === 'api' && account.provider === selection.provider
    );
  }

  private async isAudioAccount(tenantId: string, accountId: string) {
    const account = await this.dependencies.providerRepository.find(tenantId, accountId);
    return (
      account?.active === true &&
      account.mode === 'api' &&
      transcriptionProviders.some((provider) => provider === account.provider)
    );
  }

  private async isImageSelection(tenantId: string, selection: ImageGenerationSelection) {
    const account = await this.dependencies.providerRepository.find(tenantId, selection.accountId);
    return (
      account?.active === true &&
      account.provider === selection.provider &&
      account.mode === 'api' &&
      supportsImageSelection(selection)
    );
  }

  private async isActive(tenantId: string, model: DefaultConversationModel) {
    const account = await this.dependencies.providerRepository.find(tenantId, model.accountId);
    return account?.active === true && account.provider === model.provider;
  }
}
