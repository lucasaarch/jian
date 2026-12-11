import { InvalidChatRequestError } from '../llm/complete-chat.js';
import type { ModelSelection } from '../llm/ports.js';
import type { ProviderRepository } from '../providers/ports.js';
import type { WebSearch, WebSearchProvider } from '../web-search/web-search.js';

export type DefaultConversationModel = Omit<ModelSelection, 'tenantId' | 'accountId'> & {
  accountId: string;
};

export interface GatewayDefaultsValues {
  conversationModel: DefaultConversationModel | null;
  webSearchProvider: WebSearchProvider | null;
}

export interface GatewayDefaultsStore {
  read(tenantId: string): Promise<GatewayDefaultsValues>;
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

  async update(tenantId: string, changes: Partial<GatewayDefaultsValues>) {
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
    return this.dependencies.gatewayDefaultsStore.update(tenantId, changes);
  }

  async conversationModel(tenantId: string): Promise<DefaultConversationModel> {
    const { conversationModel } = await this.read(tenantId);
    if (!conversationModel) {
      throw new InvalidChatRequestError('Choose a conversation model in Settings → Defaults.');
    }
    if (!(await this.isActive(tenantId, conversationModel))) {
      throw new InvalidChatRequestError(
        'The default conversation model needs an active provider account.',
      );
    }
    return conversationModel;
  }

  private async isActive(tenantId: string, model: DefaultConversationModel) {
    const account = await this.dependencies.providerRepository.find(tenantId, model.accountId);
    return account?.active === true && account.provider === model.provider;
  }
}
