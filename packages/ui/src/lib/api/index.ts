import { createJianClient } from '@jian/sdk';
import { type GatewayConnection, gatewayConnection } from '../../platform/gateway';
import { channelCalls } from './channels';
import { readEvents } from './events';
import { integrationCalls } from './integrations';
import { libraryCalls } from './library';
import { profileCalls } from './profiles';
import { providerCalls } from './providers';
import { releaseCalls } from './releases';
import { resourceCalls } from './resources';
import { sessionCalls } from './sessions';
import { terminalCalls } from './terminals';

export * from './types';

/**
 * The panel never holds the host token: it trades it for a signed cookie the browser keeps and
 * no script can read. The header is what stops that cookie from working from another origin.
 */
export function gatewayApi(connection: GatewayConnection = gatewayConnection()) {
  const { origin, headers, credentials } = connection;
  const client = createJianClient({
    baseUrl: origin,
    headers,
    fetch: (request, init) =>
      fetch(request, {
        ...init,
        cache: 'no-store',
        credentials,
        signal: AbortSignal.any([
          ...(init?.signal ? [init.signal] : request instanceof Request ? [request.signal] : []),
          AbortSignal.timeout(30_000),
        ]),
      }),
  });

  return {
    library: libraryCalls(client),
    ...profileCalls(client),
    ...providerCalls(client),
    ...releaseCalls(client),
    ...sessionCalls(client, origin),
    ...channelCalls(client),
    ...integrationCalls(client),
    ...resourceCalls(client),
    ...terminalCalls(client),
    events: readEvents,
  };
}

export type GatewayApi = ReturnType<typeof gatewayApi>;
