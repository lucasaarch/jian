import { createTenantShards } from '#gateway/replicas/tenant-shards.js';

/** Compatibility adapter for the archived Gateway. */
export class RedisShards {
  readonly #shards;

  constructor(redisUrl: string, origin: string, masterKey: string, mode: string) {
    this.#shards = createTenantShards({
      redisUrl,
      origin,
      masterKey,
      namespace: `v1:${mode}`,
      retainTenant: 'local',
    });
  }

  get ready() {
    return this.#shards.ready();
  }

  get replicaId() {
    return this.#shards.replicaId;
  }

  start() {
    return this.#shards.start();
  }

  route(tenant: string, stop: () => void) {
    return this.#shards.route(tenant, stop);
  }

  owns(tenant: string) {
    return this.#shards.owns(tenant);
  }

  drain(durationMs: number) {
    return this.#shards.drain(durationMs);
  }

  close() {
    return this.#shards.close();
  }
}
