import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type {
  ImportCandidate,
  LocalImportSource,
  LocalImportStore,
  McpConnection,
  McpServerSummary,
} from '#gateway/core/imports/local-imports.js';
import { officialPlugins } from '#gateway/core/plugins/official-plugins.js';
import { mcpServerSpec, stdioMcpServerSpec } from '#gateway/platform/config/mcp-config.js';
import type { LegacyJianDatabase } from '#gateway/platform/database/legacy-database.js';
import { gatewaySecrets, mcpServers, skills } from '#gateway/platform/database/schema.js';
import type { CipherEnvelope, MasterKeyring } from '#gateway/platform/security/master-keyring.js';

type Transaction = Parameters<Parameters<LegacyJianDatabase['transaction']>[0]>[0];

const credentialKey = (name: string) => `mcp:${name}`;
const officialPluginFor = (settings: { officialPlugin?: unknown; url?: unknown }) =>
  officialPlugins.find(
    ({ id, endpoint }) => settings.officialPlugin === id && settings.url === endpoint,
  )?.id;

export class PostgresLocalImportStore implements LocalImportStore {
  constructor({
    database,
    masterKeyring,
  }: { database: { db: LegacyJianDatabase }; masterKeyring: MasterKeyring }) {
    this.db = database.db;
    this.keys = masterKeyring;
  }

  private readonly db: LegacyJianDatabase;
  private readonly keys: MasterKeyring;

  async add(tenantId: string, source: LocalImportSource, candidates: ImportCandidate[]) {
    return this.db.transaction(async (tx) => {
      const imported: string[] = [];
      for (const candidate of candidates) {
        if (candidate.connection) {
          if (await this.saveMcp(tx, tenantId, candidate.connection)) imported.push(candidate.id);
        } else if (candidate.skill) {
          const [saved] = await tx
            .insert(skills)
            .values({
              ...candidate.skill,
              tenantId,
              origin: { source },
            })
            .onConflictDoUpdate({
              target: [skills.tenantId, skills.name],
              set: {
                ...candidate.skill,
                origin: { source },
                available: true,
                removedAt: null,
                version: sql`${skills.version} + 1`,
                updatedAt: new Date(),
              },
              setWhere: isNotNull(skills.removedAt),
            })
            .returning({ name: skills.name });
          if (saved) imported.push(candidate.id);
        }
      }
      return imported;
    });
  }

  connectMcp(tenantId: string, connection: McpConnection): Promise<boolean> {
    return this.db.transaction((tx) => this.saveMcp(tx, tenantId, connection));
  }

  private async saveMcp(
    tx: Transaction,
    tenantId: string,
    connection: McpConnection,
  ): Promise<boolean> {
    const { name, tools } = connection;
    const settings =
      'command' in connection
        ? { version: 2, transport: 'stdio' }
        : { version: 1, url: connection.url, tools, officialPlugin: connection.officialPlugin };
    const [saved] = await tx
      .insert(mcpServers)
      .values({ tenantId, name, position: 0, server: settings })
      .onConflictDoNothing()
      .returning({ name: mcpServers.name });
    if (!saved) return false;
    // Command arguments and environment values can both contain credentials.
    const credential =
      'command' in connection ? JSON.stringify(connection) : connection.bearerToken;
    if (credential) {
      const key = credentialKey(name);
      await tx.insert(gatewaySecrets).values({
        tenantId,
        name: key,
        envelope: this.keys.encryptCredential(tenantId, key, credential),
      });
    }
    return true;
  }

  async listMcp(tenantId: string): Promise<McpServerSummary[]> {
    const rows = await this.db
      .select({ name: mcpServers.name, settings: mcpServers.server })
      .from(mcpServers)
      .where(eq(mcpServers.tenantId, tenantId))
      .orderBy(asc(mcpServers.position), asc(mcpServers.name));
    return rows.flatMap(({ name, settings }): McpServerSummary[] => {
      if (settings.version === 2 && settings.transport === 'stdio')
        return [{ name, transport: 'stdio' }];
      if (settings.version === 1) {
        return [{ name, transport: 'http', officialPlugin: officialPluginFor(settings) }];
      }
      return [];
    });
  }

  disconnectMcp(tenantId: string, name: string) {
    return this.db.transaction(async (tx) => {
      const [removed] = await tx
        .delete(mcpServers)
        .where(and(eq(mcpServers.tenantId, tenantId), eq(mcpServers.name, name)))
        .returning({ name: mcpServers.name });
      if (!removed) return false;
      await tx
        .delete(gatewaySecrets)
        .where(
          and(eq(gatewaySecrets.tenantId, tenantId), eq(gatewaySecrets.name, credentialKey(name))),
        );
      return true;
    });
  }

  async listConnections(tenantId: string, account?: string): Promise<McpConnection[]> {
    const rows = await this.db
      .select({
        name: mcpServers.name,
        settings: mcpServers.server,
        envelope: gatewaySecrets.envelope,
      })
      .from(mcpServers)
      .leftJoin(
        gatewaySecrets,
        and(
          eq(gatewaySecrets.tenantId, mcpServers.tenantId),
          eq(gatewaySecrets.name, sql`'mcp:' || ${mcpServers.name}`),
        ),
      )
      .where(
        and(
          eq(mcpServers.tenantId, tenantId),
          account === undefined ? undefined : eq(mcpServers.name, account),
        ),
      )
      .orderBy(asc(mcpServers.position), asc(mcpServers.name));
    return rows.flatMap(({ name, settings, envelope }): McpConnection[] => {
      const stdio = settings.version === 2 && settings.transport === 'stdio';
      if (settings.version !== 1 && !stdio) return [];
      const key = credentialKey(name);
      const clear = envelope
        ? this.keys.decryptCredential(tenantId, key, envelope as CipherEnvelope)
        : undefined;
      try {
        if (stdio) {
          if (!clear) return [];
          const parsed = stdioMcpServerSpec.safeParse(JSON.parse(clear.toString('utf8')));
          return parsed.success && parsed.data.name === name ? [parsed.data] : [];
        }
        const parsed = mcpServerSpec.safeParse({ name, url: settings.url, tools: settings.tools });
        if (!parsed.success) return [];
        const officialPlugin = officialPluginFor(settings);
        return [
          {
            ...parsed.data,
            bearerToken: clear?.toString('utf8'),
            ...(officialPlugin ? { officialPlugin } : {}),
          },
        ];
      } finally {
        clear?.fill(0);
      }
    });
  }

  async listSkills(tenantId: string) {
    return this.db
      .select({ name: skills.name, description: skills.description })
      .from(skills)
      .where(
        and(eq(skills.tenantId, tenantId), eq(skills.available, true), isNull(skills.removedAt)),
      )
      .orderBy(asc(skills.name));
  }

  async readSkill(tenantId: string, name: string) {
    const [record] = await this.db
      .select({ instructions: skills.instructions })
      .from(skills)
      .where(
        and(
          eq(skills.tenantId, tenantId),
          eq(skills.name, name),
          eq(skills.available, true),
          isNull(skills.removedAt),
        ),
      )
      .limit(1);
    return record?.instructions;
  }
}
