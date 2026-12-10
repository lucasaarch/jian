import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Entry } from '@napi-rs/keyring';

export interface CipherEnvelope {
  version: 1;
  iv: string;
  ciphertext: string;
  tag: string;
}

export interface WrappedDataKey {
  envelope: CipherEnvelope;
}

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const MAX_TEXT_BYTES = 1024 * 1024;
const KEYRING_SERVICE = 'jian-gateway';
const KEYRING_ACCOUNT = 'master-key';

function decodeKey(encoded: string): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4}){10}[A-Za-z0-9+/]{3}=$/.test(encoded)) {
    throw new Error('JIAN_MASTER_KEY must be base64-encoded 32-byte key material.');
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== KEY_BYTES || key.toString('base64') !== encoded) {
    throw new Error('JIAN_MASTER_KEY must be base64-encoded 32-byte key material.');
  }
  return key;
}

function loadOrCreateLocalKey(): { key: Buffer; created: boolean } {
  const entry = new Entry(KEYRING_SERVICE, KEYRING_ACCOUNT, {
    linux: { store: 'secret-service' },
  });
  const existing = entry.getPassword();
  if (existing) return { key: decodeKey(existing), created: false };

  const key = randomBytes(KEY_BYTES);
  try {
    entry.setPassword(key.toString('base64'));
  } catch (error) {
    key.fill(0);
    throw new Error('Could not save the Jian master key in the operating system keyring.', {
      cause: error,
    });
  }
  return { key, created: true };
}

function seal(key: Buffer, plaintext: Uint8Array, context: string): CipherEnvelope {
  if (plaintext.byteLength > MAX_TEXT_BYTES) throw new Error('Credential is too large.');
  const iv = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return {
    version: 1,
    iv: iv.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

function open(key: Buffer, envelope: CipherEnvelope, context: string): Buffer {
  if (envelope.version !== 1) throw new Error('Unsupported encrypted credential version.');
  const iv = Buffer.from(envelope.iv, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  if (iv.length !== NONCE_BYTES || tag.length !== 16 || ciphertext.length > MAX_TEXT_BYTES) {
    throw new Error('Malformed encrypted credential.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(context, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/** Wraps tenant data keys; provider credentials are encrypted with the tenant data key. */
export class MasterKeyring {
  private readonly masterKey: Buffer;
  readonly source: 'environment' | 'os-keyring';
  readonly generatedLocalKey: boolean;

  constructor(masterKey?: string) {
    if (masterKey) {
      this.masterKey = decodeKey(masterKey);
      this.source = 'environment';
      this.generatedLocalKey = false;
    } else {
      const result = loadOrCreateLocalKey();
      this.masterKey = result.key;
      this.source = 'os-keyring';
      this.generatedLocalKey = result.created;
    }
  }

  generateDataKey(): Buffer {
    return randomBytes(KEY_BYTES);
  }

  encryptCredential(tenantId: string, providerId: string, credential: string): CipherEnvelope {
    return seal(
      this.masterKey,
      Buffer.from(credential, 'utf8'),
      `jian:provider-credential:${tenantId}:${providerId}`,
    );
  }

  decryptCredential(tenantId: string, providerId: string, envelope: CipherEnvelope): Buffer {
    return open(this.masterKey, envelope, `jian:provider-credential:${tenantId}:${providerId}`);
  }

  wrapDataKey(tenantId: string, dataKey: Buffer): WrappedDataKey {
    if (dataKey.length !== KEY_BYTES) throw new Error('Invalid tenant data key.');
    return {
      envelope: seal(this.masterKey, dataKey, `jian:tenant-dek:${tenantId}`),
    };
  }

  unwrapDataKey(tenantId: string, wrapped: WrappedDataKey): Buffer {
    const dataKey = open(this.masterKey, wrapped.envelope, `jian:tenant-dek:${tenantId}`);
    if (dataKey.length !== KEY_BYTES) {
      dataKey.fill(0);
      throw new Error('Malformed tenant data key.');
    }
    return dataKey;
  }

  encrypt(dataKey: Buffer, plaintext: Uint8Array, context: string): CipherEnvelope {
    if (dataKey.length !== KEY_BYTES) throw new Error('Invalid tenant data key.');
    return seal(dataKey, plaintext, context);
  }

  decrypt(dataKey: Buffer, envelope: CipherEnvelope, context: string): Buffer {
    if (dataKey.length !== KEY_BYTES) throw new Error('Invalid tenant data key.');
    return open(dataKey, envelope, context);
  }
}
