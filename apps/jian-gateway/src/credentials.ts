/**
 * Seals Gateway credentials with AES-256-GCM. Callers supply a scope containing the
 * tenant and record ID, so copying an envelope into another record cannot grant access.
 * Cloud and external PostgreSQL installations share the configured key across replicas.
 * Embedded installations can keep a private key beside their PostgreSQL directory.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { config, type JianGatewayConfig } from '#gateway/config.js';

const version = 1;
const keyBytes = 32;
const nonceBytes = 12;
const tagBytes = 16;

export function createCredentials(
  config: Pick<JianGatewayConfig, 'JIAN_MASTER_KEY' | 'DATABASE_DIR'>,
) {
  let loadingKey: Promise<Buffer> | undefined;

  function key() {
    loadingKey ??= loadKey().catch((error: unknown) => {
      loadingKey = undefined;
      throw error;
    });
    return loadingKey;
  }

  async function loadKey() {
    const configured = config.JIAN_MASTER_KEY;
    const value = configured
      ? Buffer.from(configured, 'base64')
      : await loadLocalKey(`${resolve(config.DATABASE_DIR)}.key`);
    if (value.length !== keyBytes) throw new Error('Invalid Gateway credential key.');
    return value;
  }

  return {
    async seal(scope: string, value: string) {
      const nonce = randomBytes(nonceBytes);
      const cipher = createCipheriv('aes-256-gcm', await key(), nonce);
      cipher.setAAD(Buffer.from(scope));
      const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([Buffer.from([version]), nonce, cipher.getAuthTag(), ciphertext]);
    },

    async open(scope: string, envelope: Buffer) {
      const nonceEnd = 1 + nonceBytes;
      const tagEnd = nonceEnd + tagBytes;
      if (envelope[0] !== version || envelope.length <= tagEnd) {
        throw new Error('Invalid Gateway credential envelope.');
      }

      const decipher = createDecipheriv('aes-256-gcm', await key(), envelope.subarray(1, nonceEnd));
      decipher.setAAD(Buffer.from(scope));
      decipher.setAuthTag(envelope.subarray(nonceEnd, tagEnd));
      const clear = Buffer.concat([decipher.update(envelope.subarray(tagEnd)), decipher.final()]);
      try {
        return clear.toString('utf8');
      } finally {
        clear.fill(0);
      }
    },
  };
}

export const credentials = createCredentials(config);

/** Publish a complete key atomically. Concurrent first writes all read the winner's key. */
async function loadLocalKey(path: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = await mkdtemp(join(directory, '.jian-key-'));
  const candidate = join(temporary, 'key');
  const key = randomBytes(keyBytes);

  try {
    await writeFile(candidate, key, { flag: 'wx', mode: 0o600 });
    try {
      await link(candidate, path);
      return key;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      key.fill(0);
      return await readFile(path);
    }
  } finally {
    await unlink(candidate).catch(() => {});
    await rmdir(temporary).catch(() => {});
  }
}
