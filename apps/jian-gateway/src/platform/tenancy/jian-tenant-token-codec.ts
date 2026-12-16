import { createHash, randomBytes } from 'node:crypto';
import type { TenantTokenCodec } from '#gateway/core/tenancy/ports.js';

const tokenPrefix = 'jo_';

export class JianTenantTokenCodec implements TenantTokenCodec {
  generate(): { token: string; hash: string } {
    const token = `${tokenPrefix}${randomBytes(32).toString('base64url')}`;
    return { token, hash: this.hash(token) };
  }

  hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }
}
