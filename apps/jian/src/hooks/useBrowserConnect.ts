import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { openLink, webAddress } from '../platform/openExternalUrl';
import { startPluginConnect } from '../platform/pluginsApi';
import { pluginAccountsQuery } from './usePlugins';

/** How often the accounts are asked for while the person finishes in the browser, in ms. */
const pollEvery = 2_000;
/**
 * How long the gateway keeps a connect it started, in ms: past it, the page in the browser can no
 * longer finish it, so waiting longer would wait for nothing.
 */
const pendingFor = 10 * 60 * 1_000;

interface Plugin {
  id: string;
  name: string;
}

interface Pending {
  plugin: Plugin;
  openUrl: string;
  /** The plugin's accounts before it started: only one that is not among them is the answer. */
  known: Set<string>;
}

/** Where connecting a plugin in the browser stands, for one plugin. */
export type BrowserPhase = 'idle' | 'waiting' | 'expired';

/**
 * Connecting a plugin on a page of its own: the gateway gives the page, the person's browser opens
 * it, and the gateway finishes by itself when that page sends the browser back. The panel never
 * finishes it: it asks for the accounts until a new one of that plugin is there.
 */
export function useBrowserConnect(gatewayUrl: string) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [expired, setExpired] = useState<string | null>(null);
  const accounts = useQuery({
    ...pluginAccountsQuery(gatewayUrl),
    refetchInterval: pending ? pollEvery : false,
    // The person is in the browser meanwhile, so this window is rarely the one in front.
    refetchIntervalInBackground: true,
  });

  const start = useMutation({
    mutationFn: async ({ plugin }: { plugin: Plugin; known: Set<string> }) => {
      const started = await startPluginConnect(gatewayUrl, plugin);
      const address = webAddress(started.openUrl);
      if (!address) throw new Error('The gateway returned an address that cannot be opened.');
      return address;
    },
    onSuccess: (openUrl, { plugin, known }) => {
      setExpired(null);
      setPending({ plugin, openUrl, known });
      void openLink(openUrl);
    },
  });

  useEffect(() => {
    if (!pending) return;
    const fresh = accounts.data?.find(
      (one) => one.plugin === pending.plugin.id && !pending.known.has(one.id),
    );
    if (!fresh) return;
    setPending(null);
    toast.success(`${pending.plugin.name} is connected as ${fresh.name}.`);
  }, [accounts.data, pending]);

  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => {
      setPending(null);
      setExpired(pending.plugin.id);
    }, pendingFor);
    return () => clearTimeout(timer);
  }, [pending]);

  return {
    /** Does nothing until the accounts are read: see `ready`. */
    start: (plugin: Plugin) => {
      if (!accounts.data) return;
      start.mutate({
        plugin,
        known: new Set(accounts.data.filter((one) => one.plugin === plugin.id).map(({ id }) => id)),
      });
    },
    /**
     * Whether the accounts there before a start are known. Until then an account already there
     * would look new on the first poll, and read as the one just connected.
     */
    ready: accounts.data !== undefined,
    starting: start.isPending,
    error: start.error,
    phase: (id: string): BrowserPhase =>
      pending?.plugin.id === id ? 'waiting' : expired === id ? 'expired' : 'idle',
    reopen: () => {
      if (pending) void openLink(pending.openUrl);
    },
    /** Stops waiting: the page in the browser may still finish, and its account then shows. */
    cancel: () => {
      setPending(null);
      setExpired(null);
      start.reset();
    },
  };
}
