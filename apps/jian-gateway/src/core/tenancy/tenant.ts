export const LOCAL_TENANT_ID = 'local';

export class InvalidTenantIdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTenantIdError';
  }
}

export function parseTenantId(tenantId: string): string {
  if (tenantId === LOCAL_TENANT_ID || !/^[a-z0-9]{1,48}$/.test(tenantId)) {
    throw new InvalidTenantIdError(
      "Tenant ids must contain 1 to 48 lowercase letters or digits and cannot be 'local'.",
    );
  }
  return tenantId;
}
