'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { FilterSelect, PageHeading } from '../../kit';
import { gatewayApi } from '../../lib/api';
import { SettingsApi } from '../../lib/query/settings-api';
import { ReadFailed } from '../failed';
import type { ThreadGateway } from '../gateway-threads';

// An inactive gateway has no event stream here. Keep its cache private to this visit and
// independent of the active chat's offline flag. Pending mutations retain their original API.
function RemoteSettings({ gateway, children }: { gateway: ThreadGateway; children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { networkMode: 'always', retry: false },
          mutations: { networkMode: 'always', retry: false },
        },
      }),
  );
  const [api] = useState(() => gatewayApi(gateway.connection));
  return (
    <QueryClientProvider client={client}>
      <SettingsApi.Provider value={api}>{children}</SettingsApi.Provider>
    </QueryClientProvider>
  );
}

export function GatewayScope({
  gateways,
  active,
  chosen,
  choose,
  page,
  children,
}: {
  gateways: readonly ThreadGateway[];
  active?: string | undefined;
  chosen?: string | undefined;
  choose: (id: string) => void;
  page: 'providers' | 'models';
  children: ReactNode;
}) {
  const id = chosen ?? active;
  const target = gateways.find((item) => item.id === id);
  const content = <ReadFailed key={id}>{children}</ReadFailed>;
  return (
    <>
      <PageHeading
        title={page === 'providers' ? 'Providers' : 'Defaults'}
        description={
          page === 'providers'
            ? 'Manage accounts and services for this gateway.'
            : 'Choose what this gateway uses for new chats, tools and voice.'
        }
        actions={
          gateways.length > 1 || !target ? (
            <FilterSelect
              label="Gateway"
              value={id ?? ''}
              options={gateways.map((item) => ({
                value: item.id,
                label: item.name,
                detail: item.status,
              }))}
              onValueChange={choose}
              className="max-w-60"
            />
          ) : undefined
        }
      />
      {!target?.available ? (
        <p role="status" className="text-sm text-muted">
          {target
            ? `${target.name} is offline. Reconnect to edit its settings.`
            : 'Choose an available gateway to continue.'}
        </p>
      ) : target.id === active ? (
        content
      ) : (
        <RemoteSettings key={target.id} gateway={target}>
          {content}
        </RemoteSettings>
      )}
    </>
  );
}
