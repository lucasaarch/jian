import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { type GatewayConnection, LOCAL_GATEWAY_ID } from '../shared/desktop';
import type { CloudSession } from './cloud-session';

const localConnection: GatewayConnection = { id: LOCAL_GATEWAY_ID, kind: 'local', name: 'Local' };
const connectTimeoutMs = 10_000;
const vaultMissing = 'Unlock your operating system credential store to save a gateway token.';
const invalidUrl = 'Enter an HTTPS gateway origin. HTTP is allowed only on this computer.';

export interface GatewayTarget {
  address?: string;
  token?: string;
  getToken?(): Promise<string | undefined>;
  getCloudToken?(): Promise<string | undefined>;
  signal?: AbortSignal;
}

export interface GatewayVault {
  available(): Promise<boolean>;
  encrypt(token: string): Promise<Buffer>;
  decrypt(sealed: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

interface StoredGateway {
  id: string;
  name: string;
  url: string;
  sealedToken: string;
}

interface GatewayCredential {
  id: string;
  url: string;
  token: string;
}

interface RemoteGateway {
  stored: StoredGateway;
  token?: string;
  lifetime: AbortController;
}

export class GatewayRegistry {
  readonly ready: Promise<void>;
  private remote: RemoteGateway[] = [];
  private updates = Promise.resolve();

  constructor(
    private readonly local: GatewayTarget,
    private readonly file: string,
    private readonly vault: GatewayVault,
    private readonly onChange: (connections: GatewayConnection[]) => void,
    private readonly cloud?: Pick<CloudSession, 'connection' | 'target' | 'signOut'> &
      Partial<Pick<CloudSession, 'cloudAccess'>>,
  ) {
    this.ready = this.load();
    void this.ready.catch(() => console.error('Could not read the saved gateway connections.'));
  }

  list(): GatewayConnection[] {
    const cloud = this.cloud?.connection();
    return [
      localConnection,
      ...(cloud ? [cloud] : []),
      ...this.remote.map(({ stored }) => connection(stored)),
    ];
  }

  target(id: string): GatewayTarget | undefined {
    if (id === LOCAL_GATEWAY_ID) {
      if (!this.cloud?.cloudAccess) return this.local;
      return {
        ...this.local,
        getCloudToken: async () => (await this.cloud?.cloudAccess?.())?.token,
      };
    }
    const cloud = this.cloud?.target(id);
    if (cloud) return cloud;
    const remote = this.remote.find(({ stored }) => stored.id === id);
    if (!remote) return;
    return { address: remote.stored.url, token: remote.token, signal: remote.lifetime.signal };
  }

  async connect(input: unknown): Promise<GatewayConnection> {
    const { url, token, name } = gatewayInput(input);
    await this.ready;
    if (!(await this.vault.available())) throw new Error(vaultMissing);
    await verifyGateway(url, token);
    return this.update(async () => {
      const existing = this.remote.find(
        (remote) => remote.stored.url === url && remote.token === token,
      );
      if (existing && (!name || name === existing.stored.name)) return connection(existing.stored);

      const id = existing?.stored.id ?? randomUUID();
      const stored: StoredGateway = {
        id,
        name: name || new URL(url).host,
        url,
        sealedToken: existing?.stored.sealedToken ?? (await this.seal({ id, url, token })),
      };
      const remote = { stored, token, lifetime: existing?.lifetime ?? new AbortController() };
      await this.persist(
        existing
          ? this.remote.map((gateway) => (gateway === existing ? remote : gateway))
          : [...this.remote, remote],
      );
      return connection(stored);
    });
  }

  async disconnect(id: string): Promise<void> {
    if (id === this.cloud?.connection()?.id) {
      await this.cloud.signOut();
      return;
    }

    await this.update(async () => {
      const existing = this.remote.find(({ stored }) => stored.id === id);
      if (!existing) return;
      await this.persist(this.remote.filter((remote) => remote !== existing));
      existing.lifetime.abort();
    });
  }

  private update<T>(run: () => Promise<T>): Promise<T> {
    // Serialize only durable mutations; probes to independent gateways can run concurrently.
    const operation = this.updates.then(() => this.ready).then(run);
    this.updates = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }

  private async load(): Promise<void> {
    let text: string;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error('Could not read the saved gateway connections.');
    }

    let saved: unknown;
    try {
      saved = JSON.parse(text);
    } catch {
      throw new Error('The saved gateway connections are invalid.');
    }
    if (!Array.isArray(saved) || !saved.every(isStoredGateway)) {
      throw new Error('The saved gateway connections are invalid.');
    }
    if (new Set(saved.map(({ id }) => id)).size !== saved.length) {
      throw new Error('The saved gateway connections contain duplicate IDs.');
    }
    const available = saved.length > 0 && (await this.vault.available().catch(() => false));
    let needsSave = false;
    this.remote = await Promise.all(
      saved.map(async (stored: StoredGateway): Promise<RemoteGateway> => {
        const remote: RemoteGateway = { stored, lifetime: new AbortController() };
        if (!available) return remote;
        try {
          const { result, shouldReEncrypt } = await this.vault.decrypt(
            Buffer.from(stored.sealedToken, 'base64'),
          );
          const credential = restoreCredential(result, stored);
          if (!credential) return remote;
          remote.token = credential.token;
          if (shouldReEncrypt) {
            remote.stored = { ...stored, sealedToken: await this.seal(credential) };
            needsSave = true;
          }
        } catch {
          // Retain the connection if the OS vault cannot open its token on this launch.
        }
        return remote;
      }),
    );
    if (needsSave) {
      await this.save(this.remote).catch(() =>
        console.error('Could not refresh sealed gateway tokens.'),
      );
    }
    this.onChange(this.list());
  }

  private async seal(credential: GatewayCredential): Promise<string> {
    try {
      return (await this.vault.encrypt(JSON.stringify(credential))).toString('base64');
    } catch {
      throw new Error(vaultMissing);
    }
  }

  private async persist(remote: RemoteGateway[]): Promise<void> {
    await this.save(remote);
    this.remote = remote;
    this.onChange(this.list());
  }

  private async save(remote: RemoteGateway[]): Promise<void> {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(remote.map(({ stored }) => stored)), {
        mode: 0o600,
        flag: 'wx',
      });
      await rename(temporary, this.file);
    } catch {
      await rm(temporary, { force: true }).catch(() => {});
      throw new Error('Could not save the gateway connections.');
    }
  }
}

function restoreCredential(
  result: string,
  { id, url }: StoredGateway,
): GatewayCredential | undefined {
  // Bind the sealed token to its connection so edits to the profile cannot route it elsewhere.
  const credential: unknown = JSON.parse(result);
  if (
    credential &&
    typeof credential === 'object' &&
    'id' in credential &&
    credential.id === id &&
    'url' in credential &&
    credential.url === url &&
    'token' in credential &&
    typeof credential.token === 'string' &&
    isToken(credential.token)
  ) {
    return { id, url, token: credential.token };
  }
}

function connection({ id, name, url }: StoredGateway): GatewayConnection {
  return { id, kind: 'remote', name, url };
}

function gatewayInput(input: unknown): { url: string; token: string; name?: string } {
  if (!input || typeof input !== 'object') throw new Error(invalidUrl);
  const url = 'url' in input ? normalizeOrigin(input.url) : undefined;
  if (!url) throw new Error(invalidUrl);
  const token = 'token' in input && typeof input.token === 'string' ? input.token.trim() : '';
  if (!isToken(token)) throw new Error('Enter a valid gateway token.');
  const name = 'name' in input && typeof input.name === 'string' ? input.name.trim() : undefined;
  if (name && name.length > 100) throw new Error('Gateway names must be 100 characters or fewer.');
  return { url, token, name };
}

function normalizeOrigin(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 4096) return;
  const trimmed = input.trim();
  if (!/^https?:\/\/[^\s/@?#\\]+\/?$/i.test(trimmed)) return;
  const url = URL.parse(trimmed);
  if (!url || (url.protocol === 'http:' && !isLoopback(url.hostname))) return;
  return url.origin;
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '[::1]' ||
    (isIPv4(hostname) && hostname.startsWith('127.'))
  );
}

function isToken(token: string): boolean {
  return /^[!-~]{1,4096}$/.test(token);
}

function isStoredGateway(value: unknown): value is StoredGateway {
  if (!value || typeof value !== 'object') return false;
  return (
    'id' in value &&
    typeof value.id === 'string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.id) &&
    'name' in value &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    value.name.length <= 4096 &&
    'url' in value &&
    typeof value.url === 'string' &&
    normalizeOrigin(value.url) === value.url &&
    'sealedToken' in value &&
    typeof value.sealedToken === 'string' &&
    value.sealedToken.length > 0
  );
}

async function verifyGateway(url: string, token: string): Promise<void> {
  let response: Response;
  try {
    const options = {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      redirect: 'error' as const,
      signal: AbortSignal.timeout(connectTimeoutMs),
    };
    response = await fetch(`${url}/v1/catalog`, options);
    if (response.status === 404) {
      // A gateway without the catalog can still serve regular requests.
      void response.body?.cancel().catch(() => {});
      response = await fetch(`${url}/v1/agents`, options);
    }
  } catch {
    throw new Error('The gateway did not respond. Check its address and try again.');
  }
  void response.body?.cancel().catch(() => {});
  if (response.status === 401 || response.status === 403) {
    throw new Error('The gateway refused the token.');
  }
  if (
    response.status !== 200 ||
    !/^application\/json\b/i.test(response.headers.get('content-type') ?? '')
  ) {
    throw new Error('The address did not return a Jian gateway response.');
  }
}
