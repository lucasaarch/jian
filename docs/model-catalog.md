# Model catalog and homologation

Jian keeps one small curated model catalog:

- `apps/gateway/src/providers/catalog/models.json` contains exact provider IDs and only their
  models.dev metadata for catalogued entries, plus a small number of provider-documented media
  models that models.dev has not indexed yet. Its keys are the IDs Jian has chosen to offer.

Every account of a provider uses the same curated IDs, including API-key and subscription accounts.
Jian does not call provider model-list APIs. models.dev supplies model metadata, not per-account
subscription entitlements; a provider can still reject a request if that account cannot use the
selected model. Existing saved choices remain usable when an unrelated default is edited, while
newly selected models are checked against the curated catalog. It currently contains GPT-6.3 Astra,
GPT-6.2 Sol, GPT-6.1 Terra, GPT-6 Luna, Grok 4.7, Gemini Helium, Gemini 4 Carbon, Gemini 4 Neon,
Nano Banana 3, Gemini Transcribe 1, Gemini 3.8 Flash TTS, Gemini 3.8 Flash-Lite TTS, Claude Opus
5.6, Sonnet 5.6, Haiku 5.5, Fable 5.2, Qwen 3.8 27B, GPT-OSS 120B and 20B, Whisper Large V3
Turbo, Orpheus English and Arabic Saudi, Grok Imagine Image 2.0, Grok Voice Transcribe 2.0, and
Grok Text to Speech.

`grok-tts` is Jian's selectable sentinel for xAI's text-to-speech endpoint, which takes a voice ID
but no model ID. The gateway routes it to xAI's `/v1/tts` endpoint.

ChatGPT Codex accounts use the same approved OpenAI conversation IDs as API-key accounts, but their
effective context window is capped at 258,000 tokens. Codex accounts are excluded from image, audio,
transcription, and speech capability selectors.

## Updating the reference snapshot

Run:

```sh
pnpm --filter @jian/gateway models:sync
```

The command downloads models.dev's complete response into memory, then writes metadata only for
the IDs already present in `models.json`. The checked-in file stays small. Sync never adds IDs.
For a current media model that models.dev has not indexed, the file keeps a minimal entry with
`jian_verified_from` pointing to the provider's documentation. Sync preserves that entry until
models.dev supplies its own metadata. To evaluate another models.dev model, add its exact provider
ID with an empty object, run the sync command to fill its metadata, and review the resulting change.

The selected IDs are the current generations chosen by the product owner; no other provider models
are available in the model picker. Gemini Live is excluded until the Live Calls integration is
reworked. Models available only to limited-preview or enterprise allowlists are not included.
