import type { TenantRepository, TenantTokenCodec } from './ports.js';

const maxTokenLength = 512;

export interface ResolveTenantUseCase {
  execute(token: string): Promise<string | null>;
}

export class ResolveTenant implements ResolveTenantUseCase {
  constructor({
    tenantRepository,
    tenantTokenCodec,
  }: {
    tenantRepository: TenantRepository;
    tenantTokenCodec: TenantTokenCodec;
  }) {
    this.repository = tenantRepository;
    this.tokens = tenantTokenCodec;
  }

  private readonly repository: TenantRepository;
  private readonly tokens: TenantTokenCodec;

  async execute(token: string): Promise<string | null> {
    if (!token || token.length > maxTokenLength) return null;
    return this.repository.findTenantByTokenHash(this.tokens.hash(token));
  }
}
