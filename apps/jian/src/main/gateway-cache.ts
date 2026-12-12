import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { type FileHandle, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';

export type GatewayCacheKey = { gatewayId: string; group: string; path: string };

type CacheOptions = {
  now?: () => number;
  maxAgeMs?: number;
  maxEntryBytes?: number;
  maxBytes?: number;
  maxEntries?: number;
  maxWriters?: number;
  modelCatalogVersion?: string;
};

type CacheFile = { size: number; createdAt: number; lastAccess: number };
type Writer = { path: string; file: FileHandle; bytes: number };
type ResponseBytes = Uint8Array<ArrayBuffer>;

const mib = 1024 * 1024;
const scanInterval = 5 * 60 * 1000;
const magic = Buffer.from('JIANCACH');
const headerSize = magic.length + 4;
const cacheName = /^(?:[a-f0-9]{64}\.){3}cache$/;
const partName = /^\.part-[a-f0-9-]{36}$/;

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

const modelCatalogHash = hash('models');

function filename(key: GatewayCacheKey, modelCatalogVersion: string): string {
  const path = key.group === 'models' ? JSON.stringify([modelCatalogVersion, key.path]) : key.path;
  return `${hash(key.gatewayId)}.${hash(key.group)}.${hash(path)}.cache`;
}

function missing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

export class GatewayDiskCache {
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly maxEntryBytes: number;
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private readonly maxWriters: number;
  private readonly modelCatalogVersion: string;
  private readonly revisions = new Map<string, symbol>();
  private readonly activeParts = new Set<string>();
  private readonly files = new Map<string, CacheFile>();
  private mutation = Promise.resolve();
  private scannedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly directory: string,
    options: CacheOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.maxAgeMs = options.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000;
    this.maxEntryBytes = options.maxEntryBytes ?? 32 * mib;
    this.maxBytes = options.maxBytes ?? 256 * mib;
    this.maxEntries = options.maxEntries ?? 2048;
    this.maxWriters = options.maxWriters ?? 4;
    this.modelCatalogVersion = options.modelCatalogVersion ?? '1';
  }

  snapshot(gatewayId: string): symbol {
    const existing = this.revisions.get(gatewayId);
    if (existing) return existing;
    const revision = Symbol();
    this.revisions.set(gatewayId, revision);
    return revision;
  }

  async read(
    key: GatewayCacheKey,
    headersOnly = false,
    revision = this.snapshot(key.gatewayId),
  ): Promise<Response | undefined> {
    const name = filename(key, this.modelCatalogVersion);
    const path = join(this.directory, name);
    let file: FileHandle | undefined;
    try {
      await this.mutation;
      if (this.revisions.get(key.gatewayId) !== revision || !(await this.directoryExists())) return;
      if (!(await lstat(path)).isFile()) return;
      file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await file.stat();
      const now = this.now();
      const header = Buffer.alloc(headerSize);
      const bytes = stat.size - headerSize;
      const valid =
        this.validStat(name, stat, now) &&
        (await file.read(header, 0, headerSize, 0)).bytesRead === headerSize &&
        header.subarray(0, magic.length).equals(magic) &&
        header.readUInt32BE(magic.length) === bytes;
      if (!valid) {
        await file.close();
        file = undefined;
        this.discardInvalid(name, stat);
        return;
      }

      // Persist the last hit without extending the lifetime of the cached response.
      await file.utimes(new Date(now), stat.mtime).catch(() => {});
      const entry = this.files.get(name);
      if (entry?.createdAt === stat.mtimeMs) entry.lastAccess = now;
      if (this.revisions.get(key.gatewayId) !== revision) return;
      const headers = { 'content-type': 'application/json', 'content-length': String(bytes) };
      if (headersOnly) return new Response(null, { headers });
      const stream = Readable.toWeb(
        file.createReadStream({ start: headerSize, end: stat.size - 1 }),
        {
          strategy: { highWaterMark: 1 },
        },
      ) as ReadableStream<ResponseBytes>;
      file = undefined; // The stream closes the file when it ends or is cancelled.
      return new Response(stream, { headers });
    } catch {
      return undefined;
    } finally {
      await file?.close().catch(() => {});
    }
  }

  record(
    key: GatewayCacheKey,
    body: ReadableStream<ResponseBytes>,
    signal: AbortSignal,
    revision = this.snapshot(key.gatewayId),
  ): ReadableStream<ResponseBytes> {
    const current = () => !signal.aborted && this.revisions.get(key.gatewayId) === revision;
    if (!current()) return body;

    const reader = body.getReader();
    const name = filename(key, this.modelCatalogVersion);
    let writer: Writer | undefined;
    let writing = Promise.resolve();
    let started = false;
    let abandoned = false;
    let controller: ReadableStreamDefaultController<ResponseBytes>;

    const finish = async (publish: boolean) => {
      await writing;
      if (!writer) return;
      const result = writer;
      writer = undefined;
      await this.finishWriter(name, result, () => publish && !abandoned && current());
    };

    const abandon = async (reason: unknown) => {
      abandoned = true;
      signal.removeEventListener('abort', abort);
      await Promise.all([reader.cancel(reason).catch(() => {}), finish(false)]);
      reader.releaseLock();
    };

    const abort = () => {
      controller.error(signal.reason);
      void abandon(signal.reason);
    };

    const mirror = async (chunk: ResponseBytes) => {
      if (!started) {
        started = true;
        if (current() && chunk.byteLength <= this.maxEntryBytes) writer = await this.beginWriter();
      }
      if (!writer) return;
      const bytes = writer.bytes + chunk.byteLength;
      if (current() && bytes <= this.maxEntryBytes && bytes + headerSize <= this.maxBytes) {
        try {
          await writer.file.writeFile(chunk);
          writer.bytes = bytes;
          return;
        } catch {
          // The renderer still receives the unchanged network response.
        }
      }
      const discarded = writer;
      writer = undefined;
      await this.finishWriter(name, discarded, () => false);
    };

    return new ReadableStream<ResponseBytes>(
      {
        start(streamController) {
          controller = streamController;
          signal.addEventListener('abort', abort, { once: true });
        },
        async pull() {
          try {
            const result = await reader.read();
            if (abandoned) return;
            if (result.done) {
              await finish(true);
              if (abandoned) return;
              signal.removeEventListener('abort', abort);
              reader.releaseLock();
              controller.close();
              return;
            }
            writing = mirror(result.value);
            await writing;
            if (!abandoned) controller.enqueue(result.value);
          } catch (error) {
            if (abandoned) return;
            controller.error(error);
            await abandon(error);
          }
        },
        cancel: abandon,
      },
      { highWaterMark: 0 },
    );
  }

  remove(key: GatewayCacheKey): Promise<void> {
    this.revisions.delete(key.gatewayId);
    return this.mutate(async () => {
      if (await this.directoryExists())
        await this.deleteFile(filename(key, this.modelCatalogVersion));
    });
  }

  removeGateway(gatewayId: string): Promise<void> {
    return this.removeMatching(gatewayId, [`${hash(gatewayId)}.`]);
  }

  removeGroups(gatewayId: string, groups: readonly string[]): Promise<void> {
    if (groups.length === 0) return Promise.resolve();
    const prefix = hash(gatewayId);
    return this.removeMatching(
      gatewayId,
      groups.map((group) => `${prefix}.${hash(group)}.`),
    );
  }

  private removeMatching(gatewayId: string, prefixes: readonly string[]): Promise<void> {
    this.revisions.delete(gatewayId);
    return this.mutate(async () => {
      if (!(await this.directoryExists())) return;
      for (const name of await readdir(this.directory)) {
        if (cacheName.test(name) && prefixes.some((prefix) => name.startsWith(prefix))) {
          await this.deleteFile(name);
        }
      }
    });
  }

  private mutate(operation: () => Promise<void>): Promise<void> {
    // A purge can remove a newly renamed file, and invalidates queued writers before they rename.
    const result = this.mutation.then(operation).catch(() => {});
    this.mutation = result;
    return result;
  }

  private async directoryExists(): Promise<boolean> {
    return (await lstat(this.directory)).isDirectory();
  }

  private async beginWriter(): Promise<Writer | undefined> {
    if (this.activeParts.size >= this.maxWriters) return;
    const path = join(this.directory, `.part-${randomUUID()}`);
    this.activeParts.add(path);
    let file: FileHandle | undefined;
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      if (!(await this.directoryExists())) return;
      file = await open(path, 'wx', 0o600);
      await file.writeFile(Buffer.alloc(headerSize));
      return { path, file, bytes: 0 };
    } catch {
      if (file) {
        await file.close().catch(() => {});
        await unlink(path).catch(() => {});
        file = undefined;
      }
      return undefined;
    } finally {
      if (!file) this.activeParts.delete(path);
    }
  }

  private async finishWriter(name: string, writer: Writer, publish: () => boolean): Promise<void> {
    try {
      if (!publish() || writer.bytes === 0) return;
      const header = Buffer.alloc(headerSize);
      magic.copy(header);
      header.writeUInt32BE(writer.bytes, magic.length);
      if ((await writer.file.write(header, 0, headerSize, 0)).bytesWritten !== headerSize) return;
      const now = this.now();
      await writer.file.utimes(new Date(now), new Date(now));
      await writer.file.close();

      await this.mutate(async () => {
        if (!publish() || !(await this.directoryExists())) return;
        if (now - this.scannedAt >= scanInterval) await this.scan(now);
        const size = writer.bytes + headerSize;
        const room = await this.makeRoom(name, size, now);
        if (!room || !publish()) return;
        await rename(writer.path, join(this.directory, name));
        this.files.set(name, { size, createdAt: now, lastAccess: now });
      });
    } catch {
      // Cache publication is best-effort even after the network response has completed.
    } finally {
      await writer.file.close().catch(() => {});
      await unlink(writer.path).catch(() => {});
      this.activeParts.delete(writer.path);
    }
  }

  private async scan(now: number): Promise<void> {
    this.files.clear();
    for (const entry of await readdir(this.directory, { withFileTypes: true })) {
      const name = entry.name;
      const path = join(this.directory, name);
      if (cacheName.test(name) && (entry.isFile() || entry.isSymbolicLink())) {
        const stat = await lstat(path).catch(() => undefined);
        if (!stat) continue;
        if (!this.validStat(name, stat, now)) {
          await this.deleteFile(name);
        } else {
          this.files.set(name, {
            size: stat.size,
            createdAt: stat.mtimeMs,
            lastAccess: stat.atimeMs,
          });
        }
      } else if (entry.isFile() && partName.test(name) && !this.activeParts.has(path)) {
        // The profile's single-instance lock gives this cache exclusive ownership of staging files.
        await unlink(path).catch(() => {});
      }
    }
    this.scannedAt = now;
  }

  private async makeRoom(name: string, size: number, now: number): Promise<boolean> {
    let count = 1;
    let bytes = size;
    for (const [other, file] of this.files) {
      if (other === name) continue;
      if (this.expired(other, file.createdAt, now) && (await this.deleteFile(other))) continue;
      count += 1;
      bytes += file.size;
    }
    if (count <= this.maxEntries && bytes <= this.maxBytes) return true;

    const candidates = [...this.files].filter(([other]) => other !== name);
    candidates.sort(([, left], [, right]) => left.lastAccess - right.lastAccess);
    for (const [other, file] of candidates) {
      if (!(await this.deleteFile(other))) continue;
      count -= 1;
      bytes -= file.size;
      if (count <= this.maxEntries && bytes <= this.maxBytes) return true;
    }
    return false;
  }

  private expired(name: string, createdAt: number, now: number): boolean {
    return name.split('.')[1] !== modelCatalogHash && now - createdAt >= this.maxAgeMs;
  }

  private validStat(name: string, stat: Stats, now: number): boolean {
    return (
      stat.isFile() &&
      stat.size > headerSize &&
      stat.size - headerSize <= this.maxEntryBytes &&
      stat.size <= this.maxBytes &&
      !this.expired(name, stat.mtimeMs, now)
    );
  }

  private discardInvalid(name: string, opened: Stats): void {
    void this.mutate(async () => {
      if (!(await this.directoryExists())) return;
      const current = await lstat(join(this.directory, name));
      // A concurrent refresh may already have replaced the invalid file.
      if (current.dev === opened.dev && current.ino === opened.ino) await this.deleteFile(name);
    });
  }

  private async deleteFile(name: string): Promise<boolean> {
    try {
      await unlink(join(this.directory, name));
    } catch (error) {
      if (!missing(error)) return false;
    }
    this.files.delete(name);
    return true;
  }
}
