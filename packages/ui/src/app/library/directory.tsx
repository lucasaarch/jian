'use client';
import { QueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useEffect, useMemo } from 'react';
import { gatewayApi } from '../../lib/api';
import { gatewayConnection } from '../../platform/gateway';
import { useRouter } from '../../platform/navigation';
import type { ThreadGateway } from '../gateway-threads';

export type Directory = {
  active: string;
  gateways: (ThreadGateway & { state?: string; local?: boolean })[];
  open: (gatewayId: string, path: string) => void;
};
const Context = createContext<Directory | null>(null);
// The desktop remounts its panel on a gateway change. Never inherit the panel's
// offline flag or persist its authenticated integration responses in the index.
export const index = new QueryClient({
  defaultOptions: {
    queries: { networkMode: 'always', retry: false, staleTime: 0, gcTime: 300000 },
  },
});
const prefix = 'jian.library.metadata.';
export const storageKey = (id: string) => prefix + id;
export function DirectoryProvider({
  directory,
  children,
}: {
  directory: Directory | undefined;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!directory) return;
    const keep = new Set(
      directory.gateways.filter((g) => g.state !== 'unauthorized').map((g) => g.id),
    );
    const unavailable = new Set(directory.gateways.filter((g) => !g.available).map((g) => g.id));
    index.removeQueries({
      predicate: ({ queryKey: [source, , part] }) =>
        (source !== 'view' && !keep.has(String(source))) ||
        (part === 'chunk' && unavailable.has(String(source))),
    });
    try {
      for (const key of Object.keys(localStorage))
        if (key.startsWith(prefix) && !keep.has(key.slice(prefix.length)))
          localStorage.removeItem(key);
    } catch {}
  }, [directory]);
  return <Context.Provider value={directory ?? null}>{children}</Context.Provider>;
}
export function useDirectory() {
  const directory = useContext(Context);
  const router = useRouter();
  const sources = useMemo(
    () =>
      (
        directory?.gateways ?? [
          {
            id: 'web',
            name: 'This gateway',
            connection: gatewayConnection(),
            available: true,
            status: 'Connected',
            state: 'online',
            local: false,
          },
        ]
      ).map((g) => {
        const api = gatewayApi(g.connection);
        return { ...g, api, library: { ...api.library, sessionArtifacts: api.sessionArtifacts } };
      }),
    [directory?.gateways],
  );
  return {
    sources,
    active: directory?.active ?? 'web',
    open: (id: string, path: string) =>
      directory && id !== directory.active ? directory.open(id, path) : router.push(path),
  };
}
export type Source = ReturnType<typeof useDirectory>['sources'][number];
