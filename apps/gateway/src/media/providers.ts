import {
  type ImageAspect,
  type InlineMedia,
  inlineMediaSchema,
  MAX_MEDIA_BYTES,
  type ModelConfig,
} from '@jian/contracts';
import { z } from 'zod';
import { GROQ_BASE_URL, XAI_BASE_URL } from '../providers/catalog.js';
import { generateReplicate } from './replicate.js';
import { isXai, speechVoice, speechVoices } from './voices.js';

type MediaUsage = { inputTokens: number; outputTokens: number; cachedInputTokens: number };
export type MediaMeter = (usage: MediaUsage) => Promise<void>;
const usageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative().default(0),
});

async function meter(body: unknown, google: boolean, account?: MediaMeter) {
  if (!account || !body || typeof body !== 'object') return;
  const value = body as Record<string, unknown>;
  const reported = (google ? value.usageMetadata : value.usage) as
    | Record<string, unknown>
    | undefined;
  if (!reported) return;
  const parsed = usageSchema.safeParse(
    google
      ? {
          inputTokens: reported.promptTokenCount,
          outputTokens:
            Number(reported.candidatesTokenCount ?? 0) + Number(reported.thoughtsTokenCount ?? 0),
          cachedInputTokens: reported.cachedContentTokenCount ?? 0,
        }
      : { inputTokens: reported.input_tokens, outputTokens: reported.output_tokens },
  );
  if (parsed.success) await account(parsed.data);
}

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

/** OpenRouter reports usage the chat way; the meter reads it the Responses way. */
const routedUsage = (body: unknown) => {
  const usage = (body as { usage?: Record<string, unknown> } | undefined)?.usage;
  return usage
    ? {
        usage: {
          input_tokens: usage.prompt_tokens ?? 0,
          output_tokens: usage.completion_tokens ?? 0,
        },
      }
    : undefined;
};

const googleResponse = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z.array(
              z.object({
                text: z.string().optional(),
                inlineData: z.object({ mimeType: z.string(), data: z.string() }).optional(),
              }),
            ),
          })
          .optional(),
      }),
    )
    .optional(),
});

/** Reads the body with a ceiling even when the remote server omits Content-Length. */
export async function readMediaBody(
  response: Response,
  limit = MAX_MEDIA_BYTES * 2,
): Promise<Buffer> {
  if (!response.body) throw new Error('Media provider returned an empty body');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error('Media exceeds the 16 MB limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

function wav(pcm: Buffer, rate: number): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/**
 * What a provider said when it refused: the `message` of its JSON error, one line. Only that
 * field, never the raw body, which can echo the media sent; and with the request's own key and
 * anything shaped like a credential masked, since an error can quote either.
 */
async function refusal(response: Response, headers: RequestInit['headers']) {
  try {
    const body = JSON.parse((await readMediaBody(response, 8_000)).toString('utf8')) as {
      error?: { message?: unknown } | string;
      message?: unknown;
    };
    const raw =
      typeof body.error === 'string'
        ? body.error
        : typeof body.error?.message === 'string'
          ? body.error.message
          : typeof body.message === 'string'
            ? body.message
            : '';
    const sent = new Headers(headers);
    const key =
      sent.get('authorization')?.replace(/^Bearer\s+/i, '') ?? sent.get('x-goog-api-key') ?? '';

    return (key ? raw.replaceAll(key, '[REDACTED]') : raw)
      .replace(/\b(sk-|gsk_|AIza)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
  } catch {
    await response.body?.cancel().catch(() => {});
    return '';
  }
}

/** Pauses before asking a busy provider again. */
const RETRY_PAUSES_MS = [1_000, 3_000];

export class MediaProviders {
  constructor(
    private readonly fetcher: typeof fetch,
    private readonly pauses: readonly number[] = RETRY_PAUSES_MS,
  ) {}

  /**
   * A 5xx is the provider busy, not the request wrong — Gemini answers 503 when a model is
   * overloaded — so it is asked again, twice, after a growing pause. A body sent as a stream
   * cannot be sent twice, but every request here sends a string or a form, which can.
   */
  private async request(url: string, options: RequestInit) {
    let response = await this.fetcher(url, options);
    for (const pause of this.pauses) {
      if (response.status < 500 || options.signal?.aborted) break;
      await response.body?.cancel();
      await new Promise((resolve) => setTimeout(resolve, pause));
      response = await this.fetcher(url, options);
    }
    if (!response.ok) {
      const said = await refusal(response, options.headers);
      const hint =
        response.status === 429
          ? ': rate limit or quota exhausted; check provider billing and limits'
          : response.status === 404
            ? ': model unavailable; choose another model in Defaults'
            : '';
      throw new Error(
        `Media provider answered HTTP ${response.status}${hint}${said ? ` — ${said}` : ''}`,
      );
    }
    return response;
  }

  private async google(
    config: ModelConfig,
    key: string,
    parts: unknown[],
    generationConfig: unknown,
    signal: AbortSignal,
    account?: MediaMeter,
  ) {
    const response = await this.request(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.modelId)}:generateContent`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig }),
        signal,
      },
    );
    const body: unknown = JSON.parse((await readMediaBody(response)).toString('utf8'));
    await meter(body, true, account);
    const result = googleResponse.parse(body);
    return result.candidates?.[0]?.content?.parts ?? [];
  }

  async analyze(
    config: ModelConfig,
    key: string,
    media: InlineMedia,
    prompt: string,
    signal: AbortSignal,
    account?: MediaMeter,
  ): Promise<string> {
    if (config.provider === 'google') {
      const parts = await this.google(
        config,
        key,
        [{ text: prompt }, { inlineData: { mimeType: media.mimeType, data: media.data } }],
        { maxOutputTokens: 8192 },
        signal,
        account,
      );
      const text = parts
        .map((part) => part.text ?? '')
        .join('\n')
        .trim();
      if (!text) throw new Error('Media provider did not return an analysis');
      return text;
    }
    if (config.provider === 'openrouter' && media.mimeType.startsWith('audio/')) {
      // https://openrouter.ai/docs/guides/overview/multimodal/stt — JSON, the audio inline.
      const subtype = media.mimeType.split(';')[0]?.split('/')[1] ?? '';
      const response = await this.request(
        `${config.baseURL ?? OPENROUTER_BASE_URL}/audio/transcriptions`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: config.modelId,
            input_audio: {
              data: media.data,
              format: subtype === 'mpeg' ? 'mp3' : subtype.replace(/^x-/, ''),
            },
          }),
          signal,
        },
      );
      const body: unknown = JSON.parse((await readMediaBody(response, 1_000_000)).toString());
      await meter(routedUsage(body), false, account);
      return z.object({ text: z.string().min(1) }).parse(body).text;
    }
    const transcribes =
      config.provider === 'openai' || (config.provider === 'openai-compatible' && config.baseURL);
    if (transcribes && media.mimeType.startsWith('audio/')) {
      const form = new FormData();
      form.set('model', config.modelId);
      const extension =
        media.mimeType.split('/')[1] === 'mpeg' ? 'mp3' : media.mimeType.split('/')[1];
      form.set(
        'file',
        new Blob([new Uint8Array(Buffer.from(media.data, 'base64'))], { type: media.mimeType }),
        `audio.${extension}`,
      );
      // The same endpoint at OpenAI, at Groq, or on a Whisper server the owner runs.
      const base =
        config.provider === 'openai-compatible' ? config.baseURL : 'https://api.openai.com/v1';
      const response = await this.request(
        `${base}/${isXai(config) ? 'stt' : 'audio/transcriptions'}`,
        {
          method: 'POST',
          headers: key ? { authorization: `Bearer ${key}` } : {},
          body: form,
          signal,
        },
      );
      return z
        .object({ text: z.string().min(1) })
        .parse(JSON.parse((await readMediaBody(response, 100_000)).toString())).text;
    }
    throw new Error(
      'Select Gemini for audio analysis, or a transcription model from OpenAI, xAI, Groq, OpenRouter or your own server',
    );
  }

  async generate(
    kind: 'image' | 'speech',
    config: ModelConfig,
    key: string,
    prompt: string,
    voice: string | undefined,
    signal: AbortSignal,
    account?: MediaMeter,
    instructions?: string,
    aspectRatio: ImageAspect = '1:1',
    language?: string,
  ): Promise<InlineMedia> {
    if (config.provider === 'openai-codex')
      throw new Error('Image and speech generation require an OpenAI API key, not a ChatGPT login');
    if (config.provider === 'replicate') {
      if (kind !== 'image') throw new Error('Replicate only generates images');
      return generateReplicate(this.fetcher, key, config.modelId, prompt, aspectRatio, signal);
    }
    const selectedVoice = kind === 'speech' ? speechVoice(config, voice) : undefined;
    if (kind === 'speech' && instructions && !speechVoices(config).supportsInstructions)
      throw new Error(
        'This speech model does not support style instructions. Omit instructions or choose a newer speech model.',
      );
    if (kind === 'speech' && language && speechVoices(config).supportsInstructions) {
      const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(language);
      instructions = [instructions, `Speak in ${name}.`].filter(Boolean).join(' ');
    }
    if (
      kind === 'speech' &&
      config.provider === 'openai-compatible' &&
      config.baseURL === GROQ_BASE_URL
    ) {
      if (prompt.length > 200) throw new Error('Orpheus accepts at most 200 characters.');
      const response = await this.request(`${GROQ_BASE_URL}/audio/speech`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        signal,
        body: JSON.stringify({
          model: config.modelId,
          input: prompt,
          voice: selectedVoice,
          response_format: 'wav',
        }),
      });
      return {
        mimeType: 'audio/wav',
        data: (await readMediaBody(response)).toString('base64'),
        voice: true,
      };
    }
    // Gemini 3.8 TTS returns a WAV container through Interactions. Older models return PCM.
    if (
      kind === 'speech' &&
      config.provider === 'google' &&
      /^gemini-3\.8-.*tts/.test(config.modelId)
    ) {
      const response = await this.request(
        'https://generativelanguage.googleapis.com/v1beta/interactions',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          signal,
          body: JSON.stringify({
            model: config.modelId,
            store: false,
            input: [
              {
                type: 'user_input',
                content: [
                  {
                    type: 'text',
                    text: prompt,
                    ...(instructions
                      ? { annotations: [{ type: 'speech_metadata', style: instructions }] }
                      : {}),
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: { speech_config: [{ voice: selectedVoice }] },
          }),
        },
      );
      const body = JSON.parse((await readMediaBody(response)).toString());
      const { steps } = z
        .object({ steps: z.array(z.object({ type: z.string(), content: z.unknown() })) })
        .parse(body);
      const audio = steps
        .filter((step) => step.type === 'model_output')
        .flatMap((step) =>
          z.array(z.object({ type: z.string(), data: z.string().optional() })).parse(step.content),
        )
        .find((item) => item.type === 'audio');
      if (!audio?.data) throw new Error('Gemini did not return audio');
      if (account && body.usage)
        await account({
          inputTokens: Number(body.usage.total_input_tokens ?? 0),
          outputTokens: Number(body.usage.total_output_tokens ?? 0),
          cachedInputTokens: Number(body.usage.total_cached_tokens ?? 0),
        });
      return { mimeType: 'audio/wav', data: audio.data, voice: true };
    }
    if (config.provider === 'google') {
      const parts = await this.google(
        config,
        key,
        [
          {
            text:
              kind === 'speech' && instructions
                ? `Speaking style: ${instructions}\nRead only the following text aloud, without reading these instructions:\n${prompt}`
                : prompt,
          },
        ],
        kind === 'image'
          ? { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio } }
          : {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: selectedVoice } },
              },
            },
        signal,
        account,
      );
      const result = parts.find((part) =>
        part.inlineData?.mimeType.startsWith(kind === 'image' ? 'image/' : 'audio/'),
      )?.inlineData;
      if (!result)
        throw new Error(`Media provider did not return ${kind === 'image' ? 'an image' : 'audio'}`);
      if (result.mimeType.startsWith('audio/L16')) {
        const rate = Number(/rate=(\d+)/.exec(result.mimeType)?.[1] ?? 24000);
        if (rate < 8000 || rate > 96000) throw new Error('Unsupported speech sample rate');
        return {
          mimeType: 'audio/wav',
          data: wav(Buffer.from(result.data, 'base64'), rate).toString('base64'),
          voice: true,
        };
      }
      return inlineMediaSchema.parse({ ...result, ...(kind === 'speech' ? { voice: true } : {}) });
    }
    if (isXai(config))
      return this.xai(
        kind,
        config,
        key,
        prompt,
        selectedVoice,
        signal,
        account,
        aspectRatio,
        language,
      );
    if (config.provider === 'openrouter')
      return this.openrouter(
        kind,
        config,
        key,
        prompt,
        selectedVoice,
        signal,
        account,
        aspectRatio,
      );
    if (config.provider !== 'openai')
      throw new Error('Select an OpenAI API, Gemini, xAI or OpenRouter model for media generation');
    const response = await this.request(
      `https://api.openai.com/v1/${kind === 'image' ? 'images/generations' : 'audio/speech'}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        signal,
        body: JSON.stringify(
          kind === 'image'
            ? {
                model: config.modelId,
                prompt,
                n: 1,
                size: openaiImageSize(config.modelId, aspectRatio),
                ...(config.modelId.startsWith('dall-e') ? { response_format: 'b64_json' } : {}),
              }
            : {
                model: config.modelId,
                input: prompt,
                voice: selectedVoice,
                ...(instructions ? { instructions } : {}),
                response_format: 'opus',
              },
        ),
      },
    );
    const data = await readMediaBody(response);
    if (kind === 'speech')
      return { mimeType: 'audio/ogg', data: data.toString('base64'), voice: true };
    const body: unknown = JSON.parse(data.toString());
    await meter(body, false, account);
    const parsed = z
      .object({ data: z.array(z.object({ b64_json: z.string().min(1) })).min(1) })
      .parse(body);
    return { mimeType: 'image/png', data: parsed.data[0]?.b64_json ?? '' };
  }

  /**
   * OpenRouter's Image and speech APIs: an image comes back inline with its type, speech as the
   * audio itself, asked for as MP3.
   * https://openrouter.ai/docs/guides/overview/multimodal/image-generation
   * https://openrouter.ai/docs/guides/overview/multimodal/tts
   */
  private async openrouter(
    kind: 'image' | 'speech',
    config: ModelConfig,
    key: string,
    prompt: string,
    voice: string | undefined,
    signal: AbortSignal,
    account: MediaMeter | undefined,
    aspectRatio: ImageAspect,
  ): Promise<InlineMedia> {
    const response = await this.request(
      `${config.baseURL ?? OPENROUTER_BASE_URL}/${kind === 'image' ? 'images' : 'audio/speech'}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        signal,
        body: JSON.stringify(
          kind === 'image'
            ? { model: config.modelId, prompt, n: 1, aspect_ratio: aspectRatio }
            : {
                model: config.modelId,
                input: prompt,
                ...(voice ? { voice } : {}),
                response_format: 'mp3',
              },
        ),
      },
    );
    const data = await readMediaBody(response);
    if (kind === 'speech') return { mimeType: 'audio/mpeg', data: data.toString('base64') };
    const body: unknown = JSON.parse(data.toString());
    await meter(routedUsage(body), false, account);
    const image = z
      .object({
        data: z
          .array(z.object({ b64_json: z.string().min(1), media_type: z.string().nullish() }))
          .min(1),
      })
      .parse(body).data[0];
    return inlineMediaSchema.parse({
      mimeType: image?.media_type ?? 'image/png',
      data: image?.b64_json ?? '',
    });
  }

  /**
   * xAI's own endpoints: images take the shape as asked and come back inline; speech is the
   * audio itself, asked for as MP3 and made a voice note like any other.
   * https://docs.x.ai/developers/rest-api-reference/inference/images
   * https://docs.x.ai/developers/rest-api-reference/inference/voice
   */
  private async xai(
    kind: 'image' | 'speech',
    config: ModelConfig,
    key: string,
    prompt: string,
    voice: string | undefined,
    signal: AbortSignal,
    account: MediaMeter | undefined,
    aspectRatio: ImageAspect,
    language?: string,
  ): Promise<InlineMedia> {
    const response = await this.request(
      `${XAI_BASE_URL}/${kind === 'image' ? 'images/generations' : 'tts'}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        signal,
        body: JSON.stringify(
          kind === 'image'
            ? {
                model: config.modelId,
                prompt,
                n: 1,
                aspect_ratio: aspectRatio,
                response_format: 'b64_json',
              }
            : {
                text: prompt,
                voice_id: voice,
                language: language ?? 'auto',
                output_format: { codec: 'mp3' },
              },
        ),
      },
    );
    const data = await readMediaBody(response);
    if (kind === 'speech') return { mimeType: 'audio/mpeg', data: data.toString('base64') };
    const body: unknown = JSON.parse(data.toString());
    await meter(body, false, account);
    const image = z
      .object({
        data: z
          .array(z.object({ b64_json: z.string().min(1), mime_type: z.string().nullish() }))
          .min(1),
      })
      .parse(body).data[0];
    return inlineMediaSchema.parse({
      mimeType: image?.mime_type ?? 'image/jpeg',
      data: image?.b64_json ?? '',
    });
  }
}

/**
 * OpenAI draws a few sizes only: the one nearest the shape asked for, by orientation. DALL·E 2
 * is square alone.
 */
function openaiImageSize(modelId: string, aspectRatio: ImageAspect): string {
  const [width = 1, height = 1] = aspectRatio.split(':').map(Number);
  if (modelId === 'dall-e-2' || width === height) return '1024x1024';
  if (modelId === 'dall-e-3') return width > height ? '1792x1024' : '1024x1792';
  return width > height ? '1536x1024' : '1024x1536';
}
