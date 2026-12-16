import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import type { ProviderRepository } from '#gateway/core/providers/ports.js';
import type { ProviderAccount, ProviderAccountSummary } from '#gateway/core/providers/provider.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { gatewaySecrets, providers } from '#gateway/platform/database/schema.js';
import type { MasterKeyring } from '#gateway/platform/security/master-keyring.js';

function providerName(provider: ProviderAccount['provider']): string {
  const names: Record<ProviderAccount['provider'], string> = {
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    google: 'Gemini',
    openrouter: 'OpenRouter',
    groq: 'Groq',
    xai: 'xAI',
    replicate: 'Replicate',
    'openai-compatible': 'OpenAI-compatible server',
  };
  return names[provider];
}

export function toProviderAccountSummary(
  row: Pick<
    typeof providers.$inferSelect,
    'id' | 'kind' | 'authMode' | 'credential' | 'label' | 'name' | 'active'
  >,
): ProviderAccountSummary {
  return {
    id: row.id,
    provider: row.kind as ProviderAccount['provider'],
    mode:
      row.authMode === 'subscription' ||
      row.authMode === 'codex' ||
      row.credential === 'subscription' ||
      row.credential === 'subscription-token'
        ? 'subscription'
        : 'api',
    label: row.label ?? row.name,
    active: row.active,
  };
}

export class PostgresProviderRepository implements ProviderRepository {
  constructor({
    database,
    masterKeyring,
  }: {
    database: { db: LegacyJianDatabase };
    masterKeyring: MasterKeyring;
  }) {
    this.db = database.db;
    this.masterKeyring = masterKeyring;
  }

  private readonly db: LegacyJianDatabase;
  private readonly masterKeyring: MasterKeyring;

  private toAccount(row: typeof providers.$inferSelect): ProviderAccount {
    return {
      ...toProviderAccountSummary(row),
      credentialKind:
        row.credential === 'subscription' || row.credential === 'subscription-token'
          ? 'subscription-token'
          : 'api-key',
      createdAt: row.createdAt.toISOString(),
      baseUrl: row.baseUrl,
    };
  }

  async connect(input: Parameters<ProviderRepository['connect']>[0]): Promise<ProviderAccount> {
    const id = randomUUID();
    const credential = this.masterKeyring.encryptCredential(input.tenantId, id, input.credential);
    const row = await this.db.transaction(async (tx) => {
      const authMode = input.mode === 'subscription' ? 'subscription' : 'api';
      await tx
        .update(providers)
        .set({ active: false })
        .where(
          and(
            eq(providers.tenantId, input.tenantId),
            eq(providers.kind, input.provider),
            eq(providers.authMode, authMode),
            isNull(providers.revokedAt),
            eq(providers.active, true),
          ),
        );
      const [created] = await tx
        .insert(providers)
        .values({
          tenantId: input.tenantId,
          id,
          name: providerName(input.provider),
          kind: input.provider,
          authMode,
          credential: input.credentialKind,
          label: input.label,
          baseUrl: input.baseUrl,
          active: true,
        })
        .returning();
      if (!created) throw new Error('The provider account was not returned by PostgreSQL.');
      await tx.insert(gatewaySecrets).values({
        tenantId: input.tenantId,
        name: `provider:${id}`,
        envelope: credential,
      });
      return created;
    });
    return this.toAccount(row);
  }

  async list(tenantId: string): Promise<ProviderAccount[]> {
    const rows = await this.db
      .select()
      .from(providers)
      .where(and(eq(providers.tenantId, tenantId), isNull(providers.revokedAt)))
      .orderBy(asc(providers.createdAt));
    return rows.map((row) => this.toAccount(row));
  }

  async find(tenantId: string, providerId: string): Promise<ProviderAccount | null> {
    const [row] = await this.db
      .select()
      .from(providers)
      .where(
        and(
          eq(providers.tenantId, tenantId),
          eq(providers.id, providerId),
          isNull(providers.revokedAt),
        ),
      )
      .limit(1);
    return row ? this.toAccount(row) : null;
  }

  async update(
    tenantId: string,
    providerId: string,
    changes: { label?: string; credential?: string },
  ): Promise<ProviderAccount | null> {
    return this.db.transaction(async (tx) => {
      const accountScope = and(
        eq(providers.tenantId, tenantId),
        eq(providers.id, providerId),
        isNull(providers.revokedAt),
      );
      // Hold the account lock through the secret write so a concurrent revoke cannot recreate it.
      const [account] =
        changes.label === undefined
          ? await tx.select().from(providers).where(accountScope).for('update')
          : await tx
              .update(providers)
              .set({ label: changes.label })
              .where(accountScope)
              .returning();
      if (!account) return null;

      if (changes.credential !== undefined) {
        const envelope = this.masterKeyring.encryptCredential(
          tenantId,
          providerId,
          changes.credential,
        );
        const name = `provider:${providerId}`;
        const [updated] = await tx
          .update(gatewaySecrets)
          .set({ envelope, updatedAt: new Date() })
          .where(and(eq(gatewaySecrets.tenantId, tenantId), eq(gatewaySecrets.name, name)))
          .returning({ name: gatewaySecrets.name });
        if (!updated) await tx.insert(gatewaySecrets).values({ tenantId, name, envelope });
      }
      return this.toAccount(account);
    });
  }

  async activate(tenantId: string, providerId: string): Promise<ProviderAccount | null> {
    return this.db.transaction(async (tx) => {
      const [target] = await tx
        .select()
        .from(providers)
        .where(
          and(
            eq(providers.tenantId, tenantId),
            eq(providers.id, providerId),
            isNull(providers.revokedAt),
          ),
        )
        .limit(1);
      if (!target) return null;
      await tx
        .update(providers)
        .set({ active: false })
        .where(
          and(
            eq(providers.tenantId, tenantId),
            eq(providers.kind, target.kind),
            eq(providers.authMode, target.authMode ?? 'api'),
            isNull(providers.revokedAt),
            eq(providers.active, true),
            ne(providers.id, target.id),
          ),
        );
      const [activated] = await tx
        .update(providers)
        .set({ active: true })
        .where(and(eq(providers.tenantId, tenantId), eq(providers.id, providerId)))
        .returning();
      return activated ? this.toAccount(activated) : null;
    });
  }

  async revoke(tenantId: string, providerId: string): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const now = new Date();
      const changed = await tx
        .update(providers)
        .set({ active: false, revokedAt: now })
        .where(
          and(
            eq(providers.tenantId, tenantId),
            eq(providers.id, providerId),
            isNull(providers.revokedAt),
          ),
        )
        .returning({ id: providers.id });
      if (!changed.length) return false;
      await tx
        .delete(gatewaySecrets)
        .where(
          and(
            eq(gatewaySecrets.tenantId, tenantId),
            eq(gatewaySecrets.name, `provider:${providerId}`),
          ),
        );
      return true;
    });
  }
}
