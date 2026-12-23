import { McpLogins } from './agent/mcp-login.js';
import { AgentRuntime } from './agent/runtime.js';
import { createApp } from './app.js';
import { ApiChannel } from './channels/api.js';
import { ApiModels } from './channels/api-models.js';
import type { Channel } from './channels/channel.js';
import { EmailChannel } from './channels/email/channel.js';
import { ChannelRegistry } from './channels/registry.js';
import { Channels } from './channels/service.js';
import { TelegramChannel } from './channels/telegram.js';
import type { WhatsAppConnections } from './channels/whatsapp/connections.js';
import { Coordination } from './coordination/service.js';
import { recordEvent } from './core/events.js';
import { everyAfter } from './core/every-after.js';
import { gatewayRelease } from './core/release.js';
import { GitHubIntegrations } from './integrations/github.js';
import { XClient } from './integrations/x/client.js';
import { XIntegration } from './integrations/x/integration.js';
import { XTokens } from './integrations/x/tokens.js';
import { XTools } from './integrations/x/tools.js';
import { moveMcpSecrets } from './mcp/move-secrets.js';
import { ModelCatalog } from './providers/catalog-source.js';
import { CodexLogin } from './providers/codex/login.js';
import { ProviderModels } from './providers/discovery.js';
import { ModelFallback } from './providers/fallback.js';
import { TierModels } from './providers/tiers.js';
import type { RunExecutor } from './runs/executors.js';
import { RunQueue } from './runs/queue.js';
import type { SecretBox } from './security/crypto.js';
import { GatewayVault } from './security/gateway-vault.js';
import { createSafeFetch } from './security/outbound.js';
import { Vault } from './security/vault.js';
import { buildServices } from './services.js';
import { Skills } from './skills/service.js';
import { importWorkspaceSshKeys } from './ssh/import.js';
import type { StartupStage } from './startup.js';
import type { Store } from './storage/database.js';
import { Telemetry } from './telemetry/service.js';
import { Terminals } from './terminals/service.js';

/**
 * How long after one look for due schedules the next starts, in milliseconds. A schedule set for
 * 08:00 starts within about this much of it; every worker looks, and a schedule starts once
 * however many do.
 */
const SCHEDULE_TICK_MS = 15_000;
/**
 * How long after one round the workers look for pull requests due a look, in ms. Each is looked
 * at once a minute (`WATCH_EVERY_MS`); a wait this short only keeps that minute from slipping much.
 */
const PULL_TICK_MS = 15_000;
/** How long after start the first telemetry check waits, and how often it runs again, in ms. */
const TELEMETRY_FIRST_MS = 60_000;
const TELEMETRY_TICK_MS = 60 * 60_000;
/** How often Expo is asked for receipts; a ticket is only asked about once 15 minutes old. */
const RECEIPTS_TICK_MS = 15 * 60_000;
/**
 * How often a gateway that shares its database with other processes fails the files tasks
 * whose callers gave up, in ms. Until then a task's file text waits in its row.
 */
const FILES_SWEEP_MS = 60_000;

export type GatewayOptions = {
  store: Store;
  box: SecretBox;
  token: string;
  /**
   * Where the gateway's work happens: `all` serves the API and runs agents, `api` only serves,
   * `worker` only runs. A worker has no HTTP server.
   */
  role: 'all' | 'api' | 'worker';
  /** Where queued runs are executed; required unless the role is `api`. */
  executor?: RunExecutor;
  /**
   * The messaging apps agents can be reached on. The desktop app's own gateway has none: it
   * lives on a computer that is not always on, so it serves the panel's chats alone.
   */
  channels: 'all' | 'messaging' | 'none';
  /** `local` for the gateway a desktop app runs on the owner's computer. */
  mode: 'server' | 'local';
  allowPrivateOrigins: string[];
  /** Whether agents and providers may reach services on this computer itself. */
  allowLoopback?: boolean;
  trustedProxies: string[];
  /** The desktop app's own browser; absent on a server. */
  nativeBrowser?: import('./web/native.js').NativeBrowser;
  publicUrl?: string;
  timeZone?: string;
};

export type Gateway = {
  /** Migrates, starts the queue and channels, then listens when this role serves HTTP. */
  start(listen?: { host: string; port: number }): Promise<{ url?: string }>;
  stop(): Promise<void>;
  /** Which part of `start` was running, for a failure to name what to check. */
  stage(): StartupStage;
};

/** The agent's background commands, which tell the panel when one starts or ends. */
const processesOf = (store: Store) =>
  new Terminals(undefined, Date.now, (profileId, { type, ...data }) => {
    // Only a nudge to read the list again: a missed one is caught by the next.
    void recordEvent(store.db, Date.now, profileId, type, data).catch(() => {});
  });

/**
 * Everything a gateway is, from its store and keys: services, agents, channels, the HTTP API and
 * the run queue. The server image and the desktop app build it the same way; they differ in the
 * store, the executor and the channels they pass.
 */
export async function createGateway(options: GatewayOptions): Promise<Gateway> {
  const { store, box } = options;
  const outbound = createSafeFetch({
    allowPrivateOrigins: options.allowPrivateOrigins,
    ...(options.allowLoopback ? { allowLoopback: true } : {}),
  });

  // What each model can do is read from a catalog maintained outside this repository, so a model
  // released today works today. It goes out through the same guarded client as every other
  // provider call. Media routing loads it before deciding whether native vision is available.
  const catalog = new ModelCatalog(outbound.fetch);

  const vault = new Vault(store, box);
  // Vendor credentials belong to the installation; everything else a profile types is its own.
  const gatewayVault = new GatewayVault(store, box);
  const github = new GitHubIntegrations(
    store,
    gatewayVault,
    options.publicUrl,
    outbound.fetch,
    Date.now,
  );
  const x = new XIntegration(store, gatewayVault, options.publicUrl, outbound.fetch);
  const xTokens = new XTokens(store, gatewayVault, (reader) => x.app(reader), outbound.fetch);
  // The store rides along: several consumers read records no single area owns.
  const services = {
    ...buildServices({
      store,
      vault,
      gatewayVault,
      catalog,
      fetcher: outbound.fetch,
      github,
      nativeBrowser: options.nativeBrowser,
      mode: options.mode,
      role: options.role,
      ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
      ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    }),
    store,
    // A command in the background is a process of this gateway, which only a gateway that serves
    // the panel and runs the turns together can both show and let the agent stop. Split in two,
    // neither side could reach the other's processes, so none are offered.
    ...(options.role === 'all' ? { processes: processesOf(store) } : {}),
  };
  const telemetry = new Telemetry(store, {
    env: process.env,
    fetcher: outbound.fetch,
    version: gatewayRelease(),
    mode: options.mode,
    role: options.role,
  });
  services.settings.useTelemetry(telemetry);
  // Deleting a profile ends what its agent still runs.
  services.profiles.useBeforeDelete(async (profileId) => {
    void services.processes?.forgetProfile(profileId);
  });
  const codexLogin = new CodexLogin(services, gatewayVault);
  services.media.useCodexLogin(codexLogin);
  services.subscriptionUsage.useCodexLogin(codexLogin);

  const providerModels = new ProviderModels(
    { providers: services.providers, vault: gatewayVault },
    outbound.fetch,
    { catalog, codexLogin },
  );

  // A profile answers as soon as a provider exists: with no model chosen, one is taken from what
  // the provider reports and written as the profile's default.
  services.runs.useFallback(new ModelFallback(services.providers, providerModels, catalog));
  // A subagent gets the model its tier calls for, subscriptions first.
  services.work.useTiers(new TierModels(services.providers, providerModels, catalog));

  // Skill import reaches GitHub through the same guarded client, and only for the owner.
  const skills = (profileId: string) =>
    new Skills(services.skillLibrary(profileId), outbound.fetch);

  // An MCP server that wants OAuth sends the owner's browser back here, so a gateway with no
  // public address configured cannot offer that sign-in at all.
  const mcpLogins = options.publicUrl
    ? new McpLogins(gatewayVault, options.publicUrl, outbound.fetch)
    : undefined;

  const coordination = new Coordination(services);
  const whatsapp = options.channels !== 'none' ? await linkedWhatsApp(store, box) : undefined;
  // Every type the panel offers must be here: a type left out is refused as not configured.
  const adapters: Channel[] = whatsapp
    ? [
        new TelegramChannel(),
        await whatsAppChannel(whatsapp),
        ...(options.channels === 'all' ? [new ApiChannel(), new EmailChannel()] : []),
      ]
    : [];
  const channels = new Channels(services, outbound.fetch, new ChannelRegistry(adapters));

  channels.usePublicUrl(options.publicUrl, options.mode === 'local');
  // An API channel's caller names a model by its id, among what the providers list.
  channels.useModels(new ApiModels(services.providers, providerModels));

  // A colleague's late answer has no incoming message to hang a delivery on; channels give it one.
  services.peers.useDeliveries(channels);
  // Nor has a run a schedule starts in a chat: its answer goes out the same way.
  services.schedules.useDeliveries(channels);
  // A completed subagent wakes its principal in the source chat, including its channel.
  services.work.useDeliveries(channels);
  // An open session objective queues the next slice the same way after a completed turn.
  services.objectives.useDeliveries(channels);
  // Answering a mid-run question from the panel resumes a channel run the same way.
  services.runs.useDeliveries(channels);
  // A pull request's change wakes its conversation, and a channel's hears the answer there.
  services.pulls.useDeliveries(channels);
  services.sessions.useReactionDelivery((tx, session, message, emoji, runId) =>
    channels.queueReaction(tx, session, message, emoji, runId),
  );

  // Deleting a profile disconnects its channels first, inside the same transaction: a WhatsApp
  // socket a worker still holds open has to be told, not just left to find out from a missing row.
  services.profiles.useBeforeDelete((profileId, tx) => channels.revokeAll(profileId, tx));

  const runtime = new AgentRuntime(
    { ...services, mcp: { list: () => services.mcp.active() } },
    undefined,
    {
      gatewayVault,
      github,
      x: new XTools(x, new XClient(xTokens, outbound.fetch), services.media, store),
      ...(mcpLogins ? { mcpOAuth: mcpLogins.provider } : {}),
      codexLogin,
      outbound,
      pulls: services.pulls,
      storeArtifact: (run, toolName, output) => coordination.storeArtifact(run, toolName, output),
    },
  );
  services.runs.useCancellation((id) => runtime.cancel(id));

  const queue =
    options.role !== 'api' && options.executor
      ? new RunQueue(options.executor, services, runtime)
      : undefined;

  const app =
    options.role !== 'worker'
      ? createApp({
          ...services,
          github,
          x,
          codexLogin,
          providerModels,
          skills,
          channels,
          ...(whatsapp ? { whatsapp } : {}),
          ...(mcpLogins ? { mcpLogins } : {}),
          fetcher: outbound.fetch,
          token: options.token,
          ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
          mode: options.mode,
          trustedProxies: options.trustedProxies,
          ...(services.processes ? { terminals: services.processes } : {}),
        })
      : undefined;

  // Each is one run at a time: see `everyAfter`.
  const loops: Array<{ stop(): void }> = [];
  let telemetryTimer: ReturnType<typeof setInterval> | undefined;
  let stage: StartupStage = 'database';
  let stopping: Promise<void> | undefined;

  return {
    stage: () => stage,

    async start(listen) {
      stage = 'database';
      await store.migrate();
      await services.providers.migrateLegacyOllamaConnection();
      // Secrets of the MCP servers migration 0071 made the installation's; nothing once done.
      await moveMcpSecrets(store, vault, gatewayVault);
      // SSH keys that still live only as files in an earlier per-agent folder; nothing once imported.
      await importWorkspaceSshKeys(store, gatewayVault);
      // File operations a machine was doing for a caller that is gone (see there). Alone, this
      // process's restart ended every call; beside others, only those past their wait are.
      const shared = options.role !== 'all';
      await services.remote.failLeftoverFiles({ givenUpOnly: shared });
      if (shared) {
        loops.push(
          everyAfter(
            () => services.remote.failLeftoverFiles({ givenUpOnly: true }),
            FILES_SWEEP_MS,
            () => console.error('jian: files tasks could not be swept; will retry'),
          ),
        );
      }
      stage = 'queue';
      await queue?.start();

      if (options.role !== 'api') {
        whatsapp?.start((id, input, generation) => channels.receiveLinked(id, input, generation));
        channels.start();
        loops.push(
          everyAfter(
            () => services.learning.tick(),
            15000,
            () => console.error('jian: learning queue will retry'),
          ),
          everyAfter(
            () => services.schedules.fireDue(),
            SCHEDULE_TICK_MS,
            () => console.error('jian: schedules could not be started; will retry'),
          ),
          everyAfter(
            () => services.pulls.lookDue(),
            PULL_TICK_MS,
            () => console.error('jian: pull requests could not be looked at; will retry'),
          ),
          everyAfter(
            () => services.mobilePush.checkReceipts(),
            RECEIPTS_TICK_MS,
            () => {},
          ),
        );
        // Checked hourly, sent at most daily: a computer asleep at any one hour still reports.
        const report = () => void telemetry.reportIfDue().catch(() => {});
        setTimeout(report, TELEMETRY_FIRST_MS).unref();
        telemetryTimer = setInterval(report, TELEMETRY_TICK_MS);
        telemetryTimer.unref();
      }

      if (!app || !listen) return {};
      stage = 'http';
      return { url: await app.listen(listen) };
    },

    stop() {
      stopping ??= (async () => {
        codexLogin.stop();
        for (const loop of loops) loop.stop();
        clearInterval(telemetryTimer);
        // End long-lived event streams before waiting for HTTP shutdown.
        app?.server.closeAllConnections();
        await app?.close();
        await queue?.stop();
        await channels.stop();
        await whatsapp?.stop();
        await outbound.close();
        await store.close();
      })();
      return stopping;
    },
  };
}

/** WhatsApp's linked-device library is large; a gateway without channels never loads it. */
async function linkedWhatsApp(store: Store, box: SecretBox): Promise<WhatsAppConnections> {
  const [{ WhatsAppConnections }, { createWhatsAppDeviceFactory }] = await Promise.all([
    import('./channels/whatsapp/connections.js'),
    import('./channels/whatsapp/driver.js'),
  ]);
  return new WhatsAppConnections(store, box, createWhatsAppDeviceFactory());
}

async function whatsAppChannel(connections: WhatsAppConnections): Promise<Channel> {
  const { WhatsAppChannel } = await import('./channels/whatsapp/adapter.js');
  return new WhatsAppChannel(connections);
}
