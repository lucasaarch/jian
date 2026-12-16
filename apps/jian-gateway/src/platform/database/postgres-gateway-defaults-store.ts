import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  defaultOpenAiImageModel,
  type ImageGenerationSelection,
} from '#gateway/core/images/image-models.js';
import {
  type LiveVoiceDefault,
  type LiveVoiceSelection,
  liveProviders,
} from '#gateway/core/media/live-voice-provider.js';
import { defaultSpeechVoices, type SpeechSelection } from '#gateway/core/media/speech-selection.js';
import type {
  GatewayDefaultsStore,
  GatewayDefaultsValues,
} from '#gateway/core/settings/gateway-defaults.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { agents, gatewaySettings, providers } from '#gateway/platform/database/schema.js';

const conversationKey = 'default-conversation-model';
const searchKey = 'default-web-search-provider';
const legacyImageAccountKey = 'default-image-generation-account';
const imageModelKey = 'default-image-generation-model';
const speechKey = 'default-speech';
const audioKey = 'default-audio-account';
const liveVoiceKey = 'default-live-voice';
const legacyLiveVoiceKey = 'default-live-voice-account';

export class PostgresGatewayDefaultsStore implements GatewayDefaultsStore {
  private readonly db: LegacyJianDatabase;

  constructor({ database }: { database: { db: LegacyJianDatabase } }) {
    this.db = database.db;
  }

  async readAgentOverrides(tenantId: string, agentId: string) {
    const [agent] = await this.db
      .select({
        overrides: sql<
          (Partial<GatewayDefaultsValues> & { liveVoiceAccountId?: string | null }) | null
        >`${agents.model}->'defaults'`,
      })
      .from(agents)
      .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)));
    if (!agent) return null;
    if (!agent.overrides) return {};
    const { liveVoiceAccountId, ...overrides } = agent.overrides;
    if (liveVoiceAccountId !== undefined && !Object.hasOwn(overrides, 'liveVoice'))
      overrides.liveVoice = await this.readLegacyLiveVoice(tenantId, liveVoiceAccountId);
    return overrides;
  }

  async saveAgentOverrides(
    tenantId: string,
    agentId: string,
    overrides: Partial<GatewayDefaultsValues>,
    inherit: (keyof GatewayDefaultsValues)[],
  ) {
    const rows = await this.db
      .update(agents)
      .set({
        model: sql`jsonb_set(${agents.model}, '{defaults}', (coalesce(${agents.model}->'defaults', '{}'::jsonb) || ${JSON.stringify(overrides)}::jsonb)
        - ARRAY[${sql.join(
          inherit
            .flatMap((field) => (field === 'liveVoice' ? [field, 'liveVoiceAccountId'] : [field]))
            .map((field) => sql`${field}`),
          sql`, `,
        )}]::text[])`,
      })
      .where(and(eq(agents.tenantId, tenantId), eq(agents.id, agentId)))
      .returning({ id: agents.id });
    return rows.length > 0;
  }

  async read(tenantId: string, agentId?: string): Promise<GatewayDefaultsValues> {
    const overrides = agentId ? await this.readAgentOverrides(tenantId, agentId) : null;
    const rows = await this.db
      .select({ key: gatewaySettings.key, value: gatewaySettings.value })
      .from(gatewaySettings)
      .where(
        and(
          eq(gatewaySettings.tenantId, tenantId),
          inArray(gatewaySettings.key, [
            conversationKey,
            searchKey,
            legacyImageAccountKey,
            imageModelKey,
            audioKey,
            speechKey,
            liveVoiceKey,
            legacyLiveVoiceKey,
          ]),
        ),
      );
    const imageModel = rows.find(({ key }) => key === imageModelKey);
    const legacyAccount = rows.find(({ key }) => key === legacyImageAccountKey)?.value;
    const audioAccountId = rows.find(({ key }) => key === audioKey)?.value;
    const liveVoice = rows.find(({ key }) => key === liveVoiceKey);
    const legacyLiveVoice = rows.find(({ key }) => key === legacyLiveVoiceKey)?.value;
    const speech = rows.find(({ key }) => key === speechKey);
    // Older versions used the xAI transcription account for speech as well.
    const legacySpeech =
      !speech && typeof audioAccountId === 'string'
        ? (
            await this.db
              .select({ id: providers.id })
              .from(providers)
              .where(
                and(
                  eq(providers.tenantId, tenantId),
                  eq(providers.id, audioAccountId),
                  eq(providers.kind, 'xai'),
                ),
              )
              .limit(1)
          )[0]
        : undefined;
    return {
      speech: speech
        ? (speech.value as SpeechSelection | null)
        : legacySpeech
          ? { provider: 'xai', accountId: legacySpeech.id, voiceId: defaultSpeechVoices.xai }
          : null,
      conversationModel: (rows.find(({ key }) => key === conversationKey)?.value ??
        null) as GatewayDefaultsValues['conversationModel'],
      webSearchProvider: (rows.find(({ key }) => key === searchKey)?.value ??
        null) as GatewayDefaultsValues['webSearchProvider'],
      audioAccountId: typeof audioAccountId === 'string' ? audioAccountId : null,
      imageGenerationModel: imageModel
        ? (imageModel.value as ImageGenerationSelection | null)
        : typeof legacyAccount === 'string'
          ? { provider: 'openai', accountId: legacyAccount, modelId: defaultOpenAiImageModel }
          : null,
      liveVoice: liveVoice
        ? (liveVoice.value as LiveVoiceDefault | null)
        : await this.readLegacyLiveVoice(tenantId, legacyLiveVoice),
      ...overrides,
    };
  }

  private async readLegacyLiveVoice(
    tenantId: string,
    accountId: unknown,
  ): Promise<LiveVoiceSelection | null> {
    if (typeof accountId !== 'string') return null;
    const [account] = await this.db
      .select({ kind: providers.kind })
      .from(providers)
      .where(and(eq(providers.tenantId, tenantId), eq(providers.id, accountId)))
      .limit(1);
    const provider = liveProviders.find((kind) => kind === account?.kind);
    return provider ? { provider, accountId } : null;
  }

  async update(tenantId: string, changes: Partial<GatewayDefaultsValues>) {
    const values = [];
    if (changes.audioAccountId !== undefined && changes.speech === undefined) {
      const { speech } = await this.read(tenantId);
      // Freeze the legacy fallback before changing the transcription account.
      await this.db
        .insert(gatewaySettings)
        .values({
          tenantId,
          key: speechKey,
          value: speech ?? sql`'null'::jsonb`,
          updatedAt: new Date(),
        })
        .onConflictDoNothing();
    }
    const updatedAt = new Date();
    if (changes.conversationModel !== undefined) {
      values.push({
        tenantId,
        key: conversationKey,
        value: changes.conversationModel ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (changes.webSearchProvider !== undefined) {
      values.push({
        tenantId,
        key: searchKey,
        value: changes.webSearchProvider ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (changes.imageGenerationModel !== undefined) {
      values.push({
        tenantId,
        key: imageModelKey,
        value: changes.imageGenerationModel ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (changes.audioAccountId !== undefined) {
      values.push({
        tenantId,
        key: audioKey,
        value: changes.audioAccountId ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (changes.speech !== undefined) {
      values.push({
        tenantId,
        key: speechKey,
        value: changes.speech ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (changes.liveVoice !== undefined) {
      values.push({
        tenantId,
        key: liveVoiceKey,
        value: changes.liveVoice ?? sql`'null'::jsonb`,
        updatedAt,
      });
    }
    if (values.length) {
      await this.db
        .insert(gatewaySettings)
        .values(values)
        .onConflictDoUpdate({
          target: [gatewaySettings.tenantId, gatewaySettings.key],
          set: { value: sql`excluded.value`, updatedAt },
        });
    }
    return this.read(tenantId);
  }
}
