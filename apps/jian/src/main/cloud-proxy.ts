import type { CloudSession } from './cloud-session';

const accountPath = '/cloud/v1/cloud/account';
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const pluginPath = /^\/cloud\/v1\/cloud\/plugins\/(github|notion)(\/.*)$/;
const pluginRoutes = [
  { method: 'POST', path: /^\/flows$/ },
  { method: 'GET', path: new RegExp(`^/flows/${uuid}$`) },
  { method: 'POST', path: new RegExp(`^/flows/${uuid}/complete$`) },
  { method: 'GET', path: /^\/connections$/ },
  { method: 'DELETE', path: new RegExp(`^/connections/${uuid}$`) },
  { method: 'GET', path: new RegExp(`^/connections/${uuid}/(repositories|pages)$`) },
];

/** Send account-level plugin requests straight to Cloud with the desktop session. */
export async function proxyCloudRequest(
  request: Request,
  cloud: CloudSession,
): Promise<Response | undefined> {
  const { pathname, search } = new URL(request.url);
  if (!pathname.startsWith('/cloud/')) return;
  try {
    if (pathname === accountPath) {
      if (request.method === 'GET') return Response.json(await cloud.status());
      if (request.method === 'POST') {
        await cloud.start();
        return new Response(null, { status: 202 });
      }
      if (request.method === 'DELETE') {
        await cloud.signOut();
        return new Response(null, { status: 204 });
      }
    }

    const match = pluginPath.exec(pathname);
    if (
      !match ||
      !pluginRoutes.some(
        ({ method, path }) => method === request.method && path.test(match[2] ?? ''),
      )
    ) {
      return new Response(null, { status: 404 });
    }
    const access = await cloud.cloudAccess();
    if (!access) return Response.json({ error: 'Sign in to Jian Cloud.' }, { status: 401 });

    const upstream = await fetch(`${cloud.issuer}/v1/plugins/${match[1]}${match[2]}${search}`, {
      method: request.method,
      headers: { Authorization: `Bearer ${access.token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.any([request.signal, access.signal, AbortSignal.timeout(15_000)]),
      redirect: 'error',
      ...(request.body ? { body: request.body, duplex: 'half' as const } : {}),
    });
    const headers = new Headers({ 'Cache-Control': 'no-store' });
    const contentType = upstream.headers.get('content-type');
    if (contentType) headers.set('Content-Type', contentType);
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return Response.json({ error: 'Jian Cloud is unavailable.' }, { status: 503 });
  }
}
