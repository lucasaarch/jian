import { setTimeout as delay } from 'node:timers/promises';
import {
  type ImageAspect,
  inlineMediaSchema,
  MAX_MEDIA_BYTES,
  REPLICATE_IMAGE_MODEL,
} from '@jian/contracts';
import { z } from 'zod';
import { readCapped, readCappedJson } from '../core/read-capped.js';

const prediction = z.object({
  id: z.string().regex(/^[a-zA-Z0-9]+$/),
  status: z.string(),
  output: z.union([z.string(), z.array(z.string())]).nullish(),
});

export async function generateReplicate(
  fetcher: typeof fetch,
  key: string,
  model: string,
  prompt: string,
  aspectRatio: ImageAspect,
  signal: AbortSignal,
) {
  if (model !== REPLICATE_IMAGE_MODEL)
    throw new Error('Choose a supported Replicate image model in Defaults');
  const request = async (path: string, create = false) => {
    const response = await fetcher(`https://api.replicate.com/v1/${path}`, {
      method: create ? 'POST' : 'GET',
      redirect: 'error',
      signal,
      headers: {
        authorization: `Bearer ${key}`,
        ...(create
          ? { 'content-type': 'application/json', prefer: 'wait=20', 'cancel-after': '100s' }
          : {}),
      },
      ...(create
        ? {
            body: JSON.stringify({
              input: { prompt, aspect_ratio: aspectRatio, output_format: 'png' },
            }),
          }
        : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Replicate answered ${response.status}`);
    }
    return prediction.parse(await readCappedJson(response, 512000));
  };
  let result = await request(`models/${model}/predictions`, true);
  while (result.status === 'starting' || result.status === 'processing') {
    await delay(1000, undefined, { signal });
    result = await request(`predictions/${result.id}`);
  }
  const output = Array.isArray(result.output) ? result.output[0] : result.output;
  const url = output && URL.parse(output);
  if (
    result.status !== 'succeeded' ||
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    !(url.hostname === 'replicate.delivery' || url.hostname.endsWith('.replicate.delivery'))
  )
    throw new Error('Replicate did not return a supported image URL');
  // The output is hosted separately. Never send the account token to the download host.
  const response = await fetcher(url.href, { signal, redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Image download failed (${response.status})`);
  }
  const data = await readCapped(response, MAX_MEDIA_BYTES);
  if (!data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    throw new Error('Replicate did not return a PNG image');
  return inlineMediaSchema.parse({ mimeType: 'image/png', data: data.toString('base64') });
}
