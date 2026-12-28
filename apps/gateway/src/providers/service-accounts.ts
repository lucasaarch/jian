import { randomUUID } from 'node:crypto';
import type { ServiceAccount, ServiceAccountProvider } from '@jian/contracts';
import { eq } from 'drizzle-orm';
import { GatewayError } from '../core/errors.js';
import { GATEWAY_SCOPE, type GatewayVault } from '../security/gateway-vault.js';
import type { Store } from '../storage/database.js';
import { gatewaySettings } from '../storage/schema.js';

const KEY = 'service-provider-accounts';
type Account = ServiceAccount;
const vaultKey = (id: string) => `service-provider-account:${id}`;

/** Metadata is ordinary gateway settings; each credential remains encrypted in the vault. */
export class ServiceAccounts {
  constructor(
    private readonly store: Store,
    private readonly vault: GatewayVault,
  ) {}

  private async records(tx = this.store.db): Promise<Account[]> {
    const [row] = await tx
      .select()
      .from(gatewaySettings)
      .where(eq(gatewaySettings.key, KEY))
      .limit(1);
    return Array.isArray(row?.value) ? (row.value as Account[]) : [];
  }

  private async save(accounts: Account[], tx: Parameters<Parameters<Store['transaction']>[1]>[0]) {
    await tx
      .insert(gatewaySettings)
      .values({ key: KEY, value: accounts })
      .onConflictDoUpdate({
        target: gatewaySettings.key,
        set: { value: accounts, updatedAt: new Date() },
      });
  }

  async list(provider?: ServiceAccountProvider, tx = this.store.db): Promise<Account[]> {
    return (await this.records(tx)).filter((account) => !provider || account.provider === provider);
  }

  async migrateLegacy(provider: ServiceAccountProvider, legacyKey: string, name: string) {
    await this.store.transaction(GATEWAY_SCOPE, async (tx) => {
      const accounts = await this.records(tx);
      if (accounts.some((account) => account.provider === provider)) return;
      const key = await this.vault.read(legacyKey, tx);
      if (!key) return;
      const now = new Date().toISOString();
      const account: Account = { id: randomUUID(), provider, name, active: true, updatedAt: now };
      await this.vault.put(vaultKey(account.id), key, tx);
      await this.vault.discard(legacyKey, tx);
      await this.save([...accounts, account], tx);
    });
  }

  async add(provider: ServiceAccountProvider, name: string, apiKey: string): Promise<Account> {
    return this.store.transaction(GATEWAY_SCOPE, async (tx) => {
      const accounts = await this.records(tx);
      const now = new Date().toISOString();
      const account: Account = {
        id: randomUUID(),
        provider,
        name: name.trim(),
        active: true,
        updatedAt: now,
      };
      await this.vault.put(vaultKey(account.id), apiKey.trim(), tx);
      await this.save(
        [
          ...accounts.map((item) =>
            item.provider === provider ? { ...item, active: false } : item,
          ),
          account,
        ],
        tx,
      );
      return account;
    });
  }

  async activate(id: string): Promise<void> {
    await this.store.transaction(GATEWAY_SCOPE, async (tx) => {
      const accounts = await this.records(tx);
      const selected = accounts.find((account) => account.id === id);
      if (!selected) throw new GatewayError(404, 'Provider account not found');
      await this.save(
        accounts.map((account) =>
          account.provider === selected.provider
            ? { ...account, active: account.id === id }
            : account,
        ),
        tx,
      );
    });
  }

  async rename(id: string, name: string): Promise<void> {
    await this.store.transaction(GATEWAY_SCOPE, async (tx) => {
      const accounts = await this.records(tx);
      if (!accounts.some((account) => account.id === id))
        throw new GatewayError(404, 'Provider account not found');
      await this.save(
        accounts.map((account) =>
          account.id === id ? { ...account, name: name.trim() } : account,
        ),
        tx,
      );
    });
  }

  async remove(id: string): Promise<void> {
    await this.store.transaction(GATEWAY_SCOPE, async (tx) => {
      const accounts = await this.records(tx);
      const removed = accounts.find((account) => account.id === id);
      if (!removed) throw new GatewayError(404, 'Provider account not found');
      await this.vault.discard(vaultKey(id), tx);
      let next = accounts.filter((account) => account.id !== id);
      if (removed.active) {
        const replacement = next.filter((account) => account.provider === removed.provider).at(-1);
        if (replacement)
          next = next.map((account) =>
            account.id === replacement.id ? { ...account, active: true } : account,
          );
      }
      await this.save(next, tx);
    });
  }

  async activeKey(provider: ServiceAccountProvider): Promise<string | undefined> {
    const account = (await this.list(provider)).find((item) => item.active);
    return account ? this.vault.read(vaultKey(account.id)) : undefined;
  }
}
