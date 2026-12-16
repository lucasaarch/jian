import {
  type OfficialPluginId,
  officialMcpConnection,
} from '#gateway/core/plugins/official-plugins.js';

export const localImportSources = ['codex', 'claude'] as const;
export type LocalImportSource = (typeof localImportSources)[number];

interface McpConnectionOptions {
  name: string;
  tools?: string[];
}

export interface HttpMcpConnection extends McpConnectionOptions {
  url: string;
  bearerToken?: string;
  officialPlugin?: OfficialPluginId;
}

export interface StdioMcpConnection extends McpConnectionOptions {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  envVars?: string[];
}

export type McpConnection = HttpMcpConnection | StdioMcpConnection;

export interface ImportedSkill {
  name: string;
  description: string;
  instructions: string;
}

export interface ImportCandidate {
  id: string;
  kind: 'mcp' | 'skill';
  name: string;
  issue?: string;
  connection?: McpConnection;
  skill?: ImportedSkill;
}

export interface LocalImportSourceReader {
  read(source: LocalImportSource): Promise<ImportCandidate[]>;
}

export interface McpServerSummary {
  name: string;
  transport: 'http' | 'stdio';
  officialPlugin?: OfficialPluginId;
}

export interface LocalImportStore {
  listMcp(tenantId: string): Promise<McpServerSummary[]>;
  disconnectMcp(tenantId: string, name: string): Promise<boolean>;
  connectMcp(tenantId: string, connection: McpConnection): Promise<boolean>;
  add(
    tenantId: string,
    source: LocalImportSource,
    candidates: ImportCandidate[],
  ): Promise<string[]>;
}

export class LocalImports {
  constructor({
    localImportSourceReader,
    localImportStore,
  }: { localImportSourceReader: LocalImportSourceReader; localImportStore: LocalImportStore }) {
    this.reader = localImportSourceReader;
    this.store = localImportStore;
  }

  private readonly reader: LocalImportSourceReader;
  private readonly store: LocalImportStore;

  connectMcp(tenantId: string, connection: McpConnection) {
    return this.store.connectMcp(tenantId, connection);
  }

  connectOfficialPlugin(tenantId: string, plugin: OfficialPluginId, token: string, name?: string) {
    return this.store.connectMcp(tenantId, officialMcpConnection(plugin, token, name));
  }

  listMcp(tenantId: string) {
    return this.store.listMcp(tenantId);
  }

  disconnectMcp(tenantId: string, name: string) {
    return this.store.disconnectMcp(tenantId, name);
  }

  async preview(source: LocalImportSource) {
    return (await this.reader.read(source)).map(({ id, kind, name, issue }) => ({
      id,
      kind,
      name,
      issue,
    }));
  }

  async apply(tenantId: string, source: LocalImportSource, ids: string[]) {
    const selected = new Set(ids);
    const candidates = (await this.reader.read(source)).filter(
      ({ id, issue }) => selected.has(id) && !issue,
    );
    const imported = await this.store.add(tenantId, source, candidates);
    return { imported, skipped: [...selected].filter((id) => !imported.includes(id)) };
  }
}
