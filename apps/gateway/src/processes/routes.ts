import { stripVTControlCharacters } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Devices } from '../devices/service.js';
import type { SessionParams } from '../http/params.js';
import type { Sessions } from '../sessions/service.js';
import type { AgentProcesses } from './service.js';

type ProcessParams = SessionParams & { processId: string };
type ProcessRouteServices = {
  sessions: Pick<Sessions, 'session'>;
  devices: Pick<Devices, 'authenticate'>;
  commands: AgentProcesses;
  heartbeatMs?: number;
};

const HEARTBEAT_MS = 25_000;
/**
 * What a stream may hold unsent beyond the scrollback it opened with, in bytes. A reader slower
 * than the shell is cut off instead of buffered without end: it opens the stream again and gets
 * the scrollback, which is all a screen needs of what it missed.
 */
const STREAM_BUFFER = 1024 * 1024;

export function registerProcessRoutes(app: FastifyInstance, deps: ProcessRouteServices): void {
  const processes = '/v1/profiles/:profileId/sessions/:sessionId/processes';

  app.get<{ Params: SessionParams }>(processes, async (request) => {
    const { profileId, sessionId } = request.params;

    await deps.sessions.session(profileId, sessionId);

    return deps.commands.processes(profileId, sessionId);
  });

  app.post<{ Params: ProcessParams }>(`${processes}/:processId/stop`, async (request) => {
    const { profileId, sessionId, processId } = request.params;

    await deps.sessions.session(profileId, sessionId);

    return deps.commands.stopProcess(profileId, processId, sessionId);
  });

  app.get<{ Params: ProcessParams }>(`${processes}/:processId/stream`, async (request, reply) => {
    const { profileId, sessionId, processId } = request.params;
    await deps.sessions.session(profileId, sessionId);

    const raw = reply.raw;
    const send = (event: string, data: unknown) =>
      raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    let allowed = STREAM_BUFFER;
    let beat: ReturnType<typeof setInterval> | undefined;

    // Before the reply is taken over, so an unknown process is a plain 404.
    const watching = deps.commands.watch(
      profileId,
      processId,
      (event) => {
        if (event.type === 'output') {
          if (raw.writableLength > allowed) finish();
          else send('output', { data: stripVTControlCharacters(event.data) });
          return;
        }

        if (event.type === 'exit') send('exit', { exitCode: event.exitCode });
        finish();
      },
      sessionId,
    );

    // Stops listening before the response ends: a write after the end is an error of its own.
    function finish() {
      watching.stop();
      clearInterval(beat);
      if (!raw.writableEnded) raw.end();
    }

    reply.hijack();
    raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      // no-transform keeps a compressing proxy, the web server's included, from holding
      // output back to fill a gzip block.
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    raw.on('close', finish);
    raw.write(': connected\n\n');

    // In the same turn as the watch began: nothing printed since is missed or sent twice.
    if (watching.scrollback)
      send('output', { data: stripVTControlCharacters(watching.scrollback) });
    if (watching.exitCode !== undefined) {
      send('exit', { exitCode: watching.exitCode });
      finish();

      return;
    }

    allowed += raw.writableLength;
    beat = setInterval(async () => {
      // A phone was let in when the stream opened; a stream outlives any request, so its token
      // is checked again on every heartbeat, and a revoked phone reads no more.
      if (request.device) {
        const still = await deps.devices
          .authenticate(request.headers.authorization ?? '')
          .catch(() => undefined);

        if (still !== request.device) {
          finish();

          return;
        }
      }

      if (!raw.writableEnded) raw.write(': heartbeat\n\n');
    }, deps.heartbeatMs ?? HEARTBEAT_MS);
  });
}
