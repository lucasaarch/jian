import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import type { DatabaseConnection, Logger } from '../../core/ports/index.js';
import type { JianGatewayConfig } from '../config/config.js';
import { type BundledPostgres, bundledPostgres } from './bundled-postgres.js';
import { resolveMigrationsFolder } from './migration-folder.js';
import { PostgresEventNotifications } from './postgres-event-notifications.js';
import * as schema from './schema.js';

export type JianDatabase = ReturnType<typeof drizzle<typeof schema>>;

const migrationsFolder = resolveMigrationsFolder(import.meta.url);

export class PostgresDatabase implements DatabaseConnection {
  private readonly pool: Pool;
  private readonly eventNotifications: PostgresEventNotifications;
  private readonly embeddedPostgres: BundledPostgres | undefined;
  private readonly databaseDir: string | undefined;
  private readonly localPassword = 'jian-local-only';
  private readonly databaseName = 'jian';
  private readonly databasePort: number;
  private embeddedPostgresStarted = false;
  private readonly logger: Logger;
  readonly db: JianDatabase;

  constructor({ config, logger }: { config: JianGatewayConfig; logger: Logger }) {
    let connectionString = config.DATABASE_URL;
    this.logger = logger;
    this.databasePort = config.DATABASE_PORT;
    this.logger.info('Configuring database connection', {
      mode: connectionString ? 'external' : 'embedded',
    });

    if (!connectionString) {
      this.databaseDir = resolve(process.cwd(), config.DATABASE_DIR);
      this.embeddedPostgres = bundledPostgres(this.databaseDir, this.databasePort);
      const url = new URL('postgres://postgres@127.0.0.1');
      url.password = this.localPassword;
      url.port = String(config.DATABASE_PORT);
      url.pathname = `/${this.databaseName}`;
      connectionString = url.toString();
    } else {
      this.databaseDir = undefined;
    }

    this.pool = new Pool({ connectionString });
    this.eventNotifications = new PostgresEventNotifications(connectionString, logger);
    this.pool.on('error', (err) => {
      this.logger.error('PostgreSQL idle connection failed', {
        code: (err as NodeJS.ErrnoException).code,
        message: err.message,
      });
    });
    this.db = drizzle(this.pool, { schema, casing: 'snake_case' });
  }

  subscribeGatewayEvents(tenantId: string, wake: () => void): () => void {
    return this.eventNotifications.subscribe(tenantId, wake);
  }

  async migrate(): Promise<void> {
    await this.startEmbeddedPostgres();
    const startedAt = Date.now();
    this.logger.info('Applying database migrations');
    const connection = await this.pool.connect();

    try {
      await connection.query('SELECT pg_advisory_lock($1)', [4_021_959_221]);
      await migrate(this.db, { migrationsFolder });
      this.logger.info('Database migrations applied', { durationMs: Date.now() - startedAt });
    } catch (err) {
      this.logger.error('Database migrations failed', { err });
      throw err;
    } finally {
      await connection.query('SELECT pg_advisory_unlock($1)', [4_021_959_221]).catch(() => {});
      connection.release();
    }
  }

  async close(): Promise<void> {
    this.logger.info('Closing database connections');
    await this.eventNotifications.close();
    await this.pool.end();
    if (this.embeddedPostgresStarted) {
      await this.embeddedPostgres?.stop();
      this.embeddedPostgresStarted = false;
    }
    this.logger.info('Database connections closed');
  }

  private async startEmbeddedPostgres(): Promise<void> {
    if (!this.embeddedPostgres || !this.databaseDir) return;

    this.logger.info('Starting embedded PostgreSQL', { port: this.databasePort });

    try {
      await access(join(this.databaseDir, 'PG_VERSION'));
    } catch {
      await this.embeddedPostgres.initialise(this.localPassword);
    }

    if (await this.embeddedPostgres.recover(this.localPassword)) {
      this.logger.info('Recovered embedded PostgreSQL after an interrupted shutdown');
    }
    await this.embeddedPostgres.start();
    this.embeddedPostgresStarted = true;
    this.logger.info('Embedded PostgreSQL started', { port: this.databasePort });

    const admin = new Client({
      database: 'postgres',
      user: 'postgres',
      password: this.localPassword,
      host: '127.0.0.1',
      port: this.databasePort,
    });
    await admin.connect();

    try {
      const existing = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [
        this.databaseName,
      ]);
      if (existing.rowCount === 0) {
        await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(this.databaseName)}`);
      }
    } finally {
      await admin.end();
    }
  }
}
