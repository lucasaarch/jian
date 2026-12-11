import type { Logger } from '../ports/index.js';
import type { RuntimeTool } from '../runtime/runtime-tools.js';
import type { GatewayDefaults } from '../settings/gateway-defaults.js';
import type { ImageGenerationSelection, ImageModel, ImageProvider } from './image-models.js';

export interface ImageTurnScope {
  tenantId: string;
  agentId: string;
  conversationId: string;
  runId: string;
}

export const generatedImageTypes = ['image/png', 'image/jpeg', 'image/webp'] as const;

export interface GeneratedImage {
  bytes: Uint8Array;
  mimeType: (typeof generatedImageTypes)[number];
}

export interface GeneratedImageStore {
  save(scope: ImageTurnScope, image: GeneratedImage): Promise<string>;
  read(tenantId: string, id: string): Promise<GeneratedImage | undefined>;
}

export interface ImageGenerationGateway {
  listImageModels(
    tenantId: string,
    provider: ImageProvider,
    accountId: string,
  ): Promise<readonly ImageModel[]>;
  generate(input: {
    tenantId: string;
    selection: ImageGenerationSelection;
    prompt: string;
    signal?: AbortSignal;
  }): Promise<GeneratedImage>;
}

const maxPromptLength = 4_000;
const spec: RuntimeTool['spec'] = {
  name: 'generate_image',
  description:
    'Generate and display one image in the conversation when the user requests an image. ' +
    'This uses the image model and API account selected in Settings → Defaults. ' +
    'Describe the desired scene in the prompt and omit secrets and unrelated conversation details. ' +
    'Jian displays the result automatically.',
  inputSchema: {
    type: 'object',
    properties: { prompt: { type: 'string', minLength: 1, maxLength: maxPromptLength } },
    required: ['prompt'],
    additionalProperties: false,
  },
};

export class GenerateImage {
  constructor(
    private readonly dependencies: {
      gatewayDefaults: Pick<GatewayDefaults, 'imageGenerationModel'>;
      imageGenerationGateway: ImageGenerationGateway;
      generatedImageStore: GeneratedImageStore;
      logger: Pick<Logger, 'warn'>;
    },
  ) {}

  async forTurn(scope: ImageTurnScope, signal?: AbortSignal): Promise<RuntimeTool | undefined> {
    const selection = await this.dependencies.gatewayDefaults.imageGenerationModel(scope.tenantId);
    if (!selection) return undefined;

    return {
      spec,
      execute: async (input) => {
        const prompt =
          input &&
          typeof input === 'object' &&
          'prompt' in input &&
          typeof input.prompt === 'string'
            ? input.prompt.trim()
            : '';
        if (!prompt || prompt.length > maxPromptLength) {
          return { error: 'Provide an image prompt of up to 4000 characters.' };
        }
        try {
          signal?.throwIfAborted();
          const image = await this.dependencies.imageGenerationGateway.generate({
            tenantId: scope.tenantId,
            selection,
            prompt,
            signal,
          });
          signal?.throwIfAborted();
          const imageId = await this.dependencies.generatedImageStore.save(scope, image);
          return { imageId, message: 'The generated image is attached to the conversation.' };
        } catch {
          signal?.throwIfAborted();
          this.dependencies.logger.warn('Image generation failed', {
            provider: selection.provider,
          });
          return { error: 'Could not generate the image with the configured provider account.' };
        }
      },
    };
  }
}
