import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { net, protocol } from 'electron';
import { APP_URL } from '../shared/desktop';
import { proxyCloudRequest } from './cloud-proxy';
import type { CloudSession } from './cloud-session';
import type { GatewayDiskCache } from './gateway-cache';
import { proxyGatewayRequest } from './gateway-proxy';
import type { GatewayRegistry } from './gateway-registry';

const scheme = new URL(APP_URL).protocol.slice(0, -1);

/** Electron requires scheme privileges to be declared before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
  ]);
}

export function registerAppProtocol(
  gateways: GatewayRegistry,
  renderer: string,
  cache: GatewayDiskCache,
  cloud: CloudSession,
): void {
  protocol.handle(scheme, async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'app') return new Response(null, { status: 404 });
    const cloudResponse = await proxyCloudRequest(request, cloud);
    if (cloudResponse) return cloudResponse;
    const gatewayResponse = await proxyGatewayRequest(request, gateways, cache);
    if (gatewayResponse) return gatewayResponse;

    if (request.method !== 'GET') return new Response(null, { status: 405 });
    const development = process.env.ELECTRON_RENDERER_URL;
    if (development) return net.fetch(development.replace(/\/$/, '') + url.pathname + url.search);
    const file = resolve(
      renderer,
      `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`,
    );
    if (!file.startsWith(renderer + sep)) return new Response(null, { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}
