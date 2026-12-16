/**
 * Validate provider-dependent settings against the tenant's available accounts.
 * Call while holding the tenant provider-write lock so those accounts stay valid
 * until the settings commit.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { JianTransaction } from '#gateway/database/default.js';
import { supportsLiveVoice } from '#gateway/features/live-voice/protocol.js';
import { groqSpeechVoices } from '#gateway/features/media/voices.js';
import { supportsImageModel } from '#gateway/features/models/provider-catalog.js';
import { providers, webSearchConnections } from '#gateway/schema.js';
import { type Defaults, speechProviders } from './settings.js';

export class InvalidDefaultError extends Error {}

function validateGroqVoice(speech: NonNullable<Defaults['speech']>) {
  // Groq uses the voice ID to select the speech locale. `auto` defers to that voice.
  const voice = groqSpeechVoices.find(({ id }) => id === speech.voiceId);
  if (
    !voice ||
    (speech.language && speech.language !== 'auto' && speech.language !== voice.language)
  ) {
    throw new InvalidDefaultError('Choose a Groq voice that matches the spoken language.');
  }
}

/** Validate explicit choices against the tenant's active accounts before saving them. */
export async function validateSelections(
  tx: JianTransaction,
  tenantId: string,
  changes: Partial<Defaults>,
) {
  const {
    conversationModel,
    imageGenerationModel,
    liveVoice,
    speech,
    audioAccountId,
    webSearchProvider,
  } = changes;
  const live = liveVoice && 'accountId' in liveVoice ? liveVoice : null;
  const ids = [
    conversationModel?.accountId,
    imageGenerationModel?.accountId,
    live?.accountId,
    speech?.accountId,
    audioAccountId,
  ].filter((id): id is string => Boolean(id));

  if (webSearchProvider) {
    const [connection] = await tx
      .select({ provider: webSearchConnections.provider })
      .from(webSearchConnections)
      .where(
        and(
          eq(webSearchConnections.tenantId, tenantId),
          eq(webSearchConnections.provider, webSearchProvider),
        ),
      )
      .for('share');
    if (!connection)
      throw new InvalidDefaultError('Connect this web search provider before selecting it.');
  }
  if (!ids.length) return;

  const accounts = await tx
    .select({ id: providers.id, kind: providers.kind, mode: providers.mode })
    .from(providers)
    .where(
      and(eq(providers.tenantId, tenantId), eq(providers.active, true), inArray(providers.id, ids)),
    );
  const activeAccountsById = new Map(accounts.map((account) => [account.id, account]));
  const matchesActiveAccount = (
    choice: { accountId: string; provider: string },
    apiOnly = true,
  ) => {
    const account = activeAccountsById.get(choice.accountId);
    return account?.kind === choice.provider && (!apiOnly || account.mode === 'api');
  };

  if (conversationModel && !matchesActiveAccount(conversationModel, false)) {
    throw new InvalidDefaultError('Choose a model from an active provider account.');
  }
  if (
    imageGenerationModel &&
    (!matchesActiveAccount(imageGenerationModel) ||
      !supportsImageModel(imageGenerationModel.provider, imageGenerationModel.modelId))
  ) {
    throw new InvalidDefaultError('Choose a supported image model from an active API account.');
  }
  if (audioAccountId) {
    const account = activeAccountsById.get(audioAccountId);
    if (account?.mode !== 'api' || !speechProviders.safeParse(account.kind).success) {
      throw new InvalidDefaultError('Choose an active API account that supports transcription.');
    }
  }
  if (live && !matchesActiveAccount(live)) {
    throw new InvalidDefaultError(
      'Choose an active OpenAI, xAI, or Google API account for live calls.',
    );
  }
  if (live && !supportsLiveVoice(live.provider, live.voiceId)) {
    throw new InvalidDefaultError('Choose an available voice for this live provider.');
  }
  if (speech && !matchesActiveAccount(speech)) {
    throw new InvalidDefaultError('Choose an active API account that supports voice replies.');
  }
  if (speech?.provider === 'groq') validateGroqVoice(speech);
}
