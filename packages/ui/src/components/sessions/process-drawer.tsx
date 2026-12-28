'use client';

import { useQuery } from '@tanstack/react-query';
import { Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Action } from '../../kit';
import type { AgentProcess, GatewayApi } from '../../lib/api';
import { GatewayAnswer } from '../../lib/api/result';
import { keys } from '../../lib/query/keys';
import { useCrew } from '../../lib/stores/crew';
import { InspectorContent, useInspectorHosted } from './inspector-host';

type ProcessApi = Pick<GatewayApi, 'sessionProcesses' | 'stopSessionProcess' | 'processLog'>;

/** Where it stands, in a few words. No record is a process the gateway no longer has. */
function processStatus(process: AgentProcess | undefined): string {
  if (!process) return 'Ended: the gateway restarted';
  if (process.status === 'running') return 'Running';
  if (process.status === 'stopped') return 'Stopped';
  return `Exited ${process.exitCode ?? 0}`;
}

/** Stops a command, and says so when the gateway could not. */
export async function stopProcess(
  api: Pick<GatewayApi, 'stopSessionProcess'>,
  profileId: string,
  process: Pick<AgentProcess, 'id' | 'sessionId'>,
) {
  try {
    await api.stopSessionProcess(profileId, process.sessionId, process.id);
  } catch (error) {
    toast.error(error instanceof Error ? error.message : 'The process could not be stopped.');
  }
}

function ProcessView({
  api,
  profileId,
  processId,
  title,
}: {
  api: ProcessApi;
  profileId: string;
  processId: string;
  title: string;
}) {
  const log = useRef<HTMLPreElement>(null);
  const [output, setOutput] = useState('');
  const [connection, setConnection] = useState<'open' | 'retry' | 'gone'>('open');
  const sessionId = useCrew((state) => state.sessionId);
  const [stopping, setStopping] = useState(false);
  const { data: processes } = useQuery({
    queryKey: keys.sessionProcesses(profileId, sessionId),
    queryFn: () => api.sessionProcesses(profileId, sessionId as string),
    enabled: Boolean(sessionId),
  });
  const process = processes?.find((item) => item.id === processId);
  // Until the list arrives, only a stream that says it is gone is told to be over.
  const known = processes !== undefined || connection === 'gone';
  const status = known ? processStatus(process) : 'Running';
  const running = process?.status === 'running';

  useEffect(() => {
    if (!sessionId) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const listen = async () => {
      let ended = false;
      try {
        await api.processLog(
          profileId,
          sessionId,
          processId,
          {
            opened() {
              setConnection('open');
              setOutput('');
            },
            output(chunk) {
              setOutput((previous) => (previous + chunk).slice(-256000));
            },
            exit() {
              ended = true;
            },
          },
          abort.signal,
        );
      } catch (error) {
        if (error instanceof GatewayAnswer && error.status === 404) {
          setConnection('gone');
          return;
        }
      }
      if (!ended && !abort.signal.aborted) {
        setConnection('retry');
        timer = setTimeout(listen, 2000);
      }
    };
    void listen();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [api, profileId, sessionId, processId]);
  const follow = useRef(true);
  useEffect(() => {
    if (output && log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [output]);
  return (
    <section aria-label="Process" className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-10 shrink-0 items-center gap-3 border-b border-glass-edge py-1.5 pr-(--inspector-inset) pl-3 text-xs">
        <code
          className="min-w-0 flex-1 truncate font-mono text-ink"
          title={process?.command ?? title}
        >
          {process?.command ?? title}
        </code>
        <span role="status" className="shrink-0 text-muted">
          {connection === 'retry' ? 'Reconnecting…' : status}
        </span>
        {running && process && (
          <Action
            size="small"
            tone="danger"
            busy={stopping}
            onClick={async () => {
              setStopping(true);
              await stopProcess(api, profileId, process);
              setStopping(false);
            }}
          >
            <Square size={11} aria-hidden="true" fill="currentColor" />
            Stop
          </Action>
        )}
      </header>
      <pre
        ref={log}
        role="log"
        aria-live="off"
        aria-label="Process output"
        className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all p-3 font-mono text-xs text-ink"
        onScroll={({ currentTarget: el }) => {
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
        }}
      >
        {output}
      </pre>
    </section>
  );
}

/**
 * A command the agent runs in the background, in the Inspector: what it prints, read only, with
 * its state and the way to stop it. An ended one keeps its tab, with how it ended.
 */
export function ProcessDrawer({ api, profileId }: { api: ProcessApi; profileId: string }) {
  const tab = useCrew((state) => state.tabs.find((item) => item.key === state.following));
  const hosted = useInspectorHosted();

  if (!hosted || tab?.kind !== 'process') return null;

  return (
    <InspectorContent>
      <ProcessView
        key={tab.processId}
        api={api}
        profileId={profileId}
        processId={tab.processId}
        title={tab.title}
      />
    </InspectorContent>
  );
}
