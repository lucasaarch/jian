export const imageProviders = ['openai', 'google', 'xai', 'openrouter', 'replicate'] as const;
export type ImageProvider = (typeof imageProviders)[number];

export interface ImageModel {
  id: string;
  label: string;
}

export interface ImageGenerationSelection {
  provider: ImageProvider;
  accountId: string;
  modelId: string;
}

export const defaultOpenAiImageModel = 'gpt-image-2.6-flare';

export const imageModelPresets: Record<
  Exclude<ImageProvider, 'openrouter'>,
  readonly ImageModel[]
> = {
  openai: [
    { id: defaultOpenAiImageModel, label: 'GPT Image 2.6 Flare' },
    { id: 'gpt-image-2.6-sunburst', label: 'GPT Image 2.6 Sunburst' },
  ],
  google: [
    { id: 'gemini-3.1-flash-image', label: 'Gemini 3.1 Flash Image' },
    { id: 'gemini-3-pro-image', label: 'Gemini 3 Pro Image' },
  ],
  xai: [{ id: 'grok-imagine-image-2.0', label: 'Grok Imagine Image 2.0' }],
  replicate: [{ id: 'black-forest-labs/flux-schnell', label: 'FLUX.1 Schnell' }],
};

export function supportsImageSelection({
  provider,
  modelId,
}: Pick<ImageGenerationSelection, 'provider' | 'modelId'>) {
  return provider === 'openrouter'
    ? modelId.length <= 200 && /^[\w.-]+\/[\w.:-]+$/.test(modelId)
    : imageModelPresets[provider].some((model) => model.id === modelId);
}
