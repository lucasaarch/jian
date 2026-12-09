import type { TenantRepository, TenantTokenCodec } from './ports.js';

const maxTokenLength = 512;

export interface ResolveTenantUseCase {
  execute(token: string): Promise<string | null>;
}

export class ResolveTenant implements ResolveTenantUseCase {
  constructor(
    private readonly repository: TenantRepository,
    private readonly tokens: TenantTokenCodec,
  ) {}

  async execute(token: string): Promise<string | null> {
    if (!token || token.length > maxTokenLength) return null;
    return this.repository.findTenantByTokenHash(this.tokens.hash(token));
  }
}
