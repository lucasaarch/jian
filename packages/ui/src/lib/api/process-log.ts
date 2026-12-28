import { gatewayConnection } from '../../platform/gateway';
import { readFrames } from './frames';

type LogHandlers = {
  /** The gateway answered: what follows starts with everything the process kept so far. */
  opened(): void;
  output(data: string): void;
  exit(exitCode: number): void;
};

/**
 * The longest frame a screen takes, in characters: the whole scrollback as JSON, where a control
 * character is six. Past it the stream is not one this panel understands.
 */
const FRAME_MAX = 8_000_000;

export async function processLog(
  profileId: string,
  sessionId: string,
  processId: string,
  handlers: LogHandlers,
  signal: AbortSignal,
): Promise<void> {
  const { origin, headers, credentials } = gatewayConnection();

  await readFrames({
    signal,
    refusal: 'Process output is unavailable.',
    maxFrame: FRAME_MAX,
    open: (opening) =>
      fetch(
        `${origin}/v1/profiles/${profileId}/sessions/${sessionId}/processes/${processId}/stream`,
        {
          headers,
          credentials,
          cache: 'no-store',
          signal: opening,
        },
      ),
    opened: handlers.opened,
    frame: (block) => tell(block, handlers),
  });
}

function tell(block: string, handlers: LogHandlers) {
  let type = '';
  let data: { data?: unknown; exitCode?: unknown } | undefined;

  for (const line of block.split('\n')) {
    if (line.startsWith('event: ')) type = line.slice(7).trim();
    if (line.startsWith('data: ')) {
      try {
        data = JSON.parse(line.slice(6));
      } catch {
        data = undefined;
      }
    }
  }

  if (type === 'output' && typeof data?.data === 'string') handlers.output(data.data);
  if (type === 'exit' && typeof data?.exitCode === 'number') handlers.exit(data.exitCode);
}
