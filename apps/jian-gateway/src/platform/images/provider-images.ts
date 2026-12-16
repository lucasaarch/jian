import { setTimeout as delay } from 'node:timers/promises';
import type { GeneratedImage } from '#gateway/core/images/generate-image.js';
import {
  type ImageGenerationSelection,
  type ImageModel,
  type ImageProvider,
  imageModelPresets,
  supportsImageSelection,
} from '#gateway/core/images/image-models.js';
import { boundedFetch } from '#gateway/platform/http-client/bounded-fetch.js';

const openRouter = 'https://openrouter.ai/api/v1';
const replicate = 'https://api.replicate.com/v1';
const rasterFormats = new Set(['png', 'jpeg', 'webp']);

interface OpenRouterImageModel {
  id?: string;
  name?: string;
  supported_parameters?: {
    output_format?: { values?: string[] };
  };
}

async function jsonRequest<T>(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  body?: object,
): Promise<T> {
  const response = await boundedFetch(url, {
    headers: body ? { ...headers, 'content-type': 'application/json' } : headers,
    redirect: 'error',
    signal,
    ...(body && { method: 'POST', body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`Image provider request failed (${response.status}).`);
  }
  return (await response.json()) as T;
}

export async function listImageModels(
  provider: ImageProvider,
  credential: string,
): Promise<readonly ImageModel[]> {
  if (provider !== 'openrouter') return imageModelPresets[provider];
  const { data } = await jsonRequest<{ data?: OpenRouterImageModel[] }>(
    `${openRouter}/images/models`,
    { authorization: `Bearer ${credential}` },
    AbortSignal.timeout(12_000),
  );
  return (data ?? []).flatMap(({ id, name, supported_parameters }) => {
    const formats = supported_parameters?.output_format?.values;
    if (formats?.length && !formats.some((format) => rasterFormats.has(format))) return [];
    if (!id || !supportsImageSelection({ provider, modelId: id })) return [];
    return [{ id, label: name?.slice(0, 160) || id }];
  });
}

export async function generateProviderImage(
  selection: ImageGenerationSelection,
  credential: string,
  prompt: string,
  cancellation?: AbortSignal,
): Promise<GeneratedImage> {
  if (!supportsImageSelection(selection)) throw new Error('Unsupported image model.');
  const deadline = AbortSignal.timeout(110_000);
  const signal = cancellation ? AbortSignal.any([cancellation, deadline]) : deadline;
  const { provider, modelId: model } = selection;
  const headers = { authorization: `Bearer ${credential}` };

  if (provider === 'replicate') {
    return readImage(await generateOnReplicate(model, prompt, headers, signal));
  }
  if (provider === 'google') {
    const result = await jsonRequest<{
      candidates?: Array<{
        content?: { parts?: Array<{ thought?: boolean; inlineData?: { data?: string } }> };
      }>;
    }>(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { 'x-goog-api-key': credential },
      signal,
      {
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
      },
    );
    const data = result.candidates
      ?.flatMap(({ content }) => content?.parts ?? [])
      .find((part) => !part.thought && part.inlineData?.data)?.inlineData?.data;
    return decodeImage(data);
  }

  const url =
    provider === 'openai'
      ? 'https://api.openai.com/v1/images/generations'
      : provider === 'xai'
        ? 'https://api.x.ai/v1/images/generations'
        : `${openRouter}/images`;
  const result = await jsonRequest<{ data?: Array<{ b64_json?: string }> }>(url, headers, signal, {
    model,
    prompt,
    n: 1,
    ...(provider === 'openai' && { size: '1024x1024', output_format: 'png' }),
    ...(provider === 'xai' && { response_format: 'b64_json' }),
  });
  return decodeImage(result.data?.[0]?.b64_json);
}

interface Prediction {
  id: string;
  status: 'starting' | 'processing' | 'succeeded' | 'failed' | 'canceled';
  output?: string | string[] | null;
}

async function generateOnReplicate(
  model: string,
  prompt: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Buffer> {
  let prediction = await jsonRequest<Prediction>(
    `${replicate}/models/${model}/predictions`,
    { ...headers, prefer: 'wait=20', 'cancel-after': '100s' },
    signal,
    { input: { prompt, output_format: 'png' } },
  );
  while (prediction.status === 'starting' || prediction.status === 'processing') {
    if (!/^[A-Za-z0-9]+$/.test(prediction.id)) throw new Error('Invalid Replicate prediction.');
    await delay(1_000, undefined, { signal });
    prediction = await jsonRequest<Prediction>(
      `${replicate}/predictions/${prediction.id}`,
      headers,
      signal,
    );
  }
  const output = Array.isArray(prediction.output) ? prediction.output[0] : prediction.output;
  const url =
    prediction.status === 'succeeded' && typeof output === 'string' ? URL.parse(output) : null;
  if (
    url?.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    (url.hostname !== 'replicate.delivery' && !url.hostname.endsWith('.replicate.delivery'))
  ) {
    throw new Error('Replicate did not return a supported image URL.');
  }
  // The CDN must never receive the API token or redirect this download to another host.
  const response = await boundedFetch(url, { redirect: 'error', signal });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error(`Image download failed (${response.status}).`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function decodeImage(data: unknown): GeneratedImage {
  if (typeof data !== 'string' || !data) throw new Error('The provider did not return an image.');
  return readImage(Buffer.from(data, 'base64'));
}

function readImage(bytes: Buffer): GeneratedImage {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    return { bytes, mimeType: 'image/png' };
  }
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') {
    return { bytes, mimeType: 'image/jpeg' };
  }
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return { bytes, mimeType: 'image/webp' };
  }
  throw new Error('The provider did not return a PNG, JPEG, or WebP image.');
}
