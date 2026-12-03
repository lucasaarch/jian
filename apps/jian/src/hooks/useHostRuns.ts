import type { AgentSummary, RunView } from '@jian/protocol';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { endedSince, isNotable, leftBy, workingAgents } from '../lib/hostRuns';
import type { ThreadData } from '../lib/thread';
import { runEnded, runsWorking } from '../platform/desktop';
import { listMessages } from '../platform/threadsApi';
import { keys } from './threadKeys';
import { useTauri } from './useTauri';
import { useActivity } from './useThreads';

/**
 * Tells the desktop host what the tray and the notices need, from the runs the client socket
 * brings: how many agents are at work, and what a run left when it ended. Nothing in a browser.
 */
export function useHostRuns(gatewayUrl: string, agents: AgentSummary[]) {
  const { tauri } = useTauri();
  const client = useQueryClient();
  const activity = useActivity(gatewayUrl);
  const seen = useRef(new Map<string, RunView['state']>());
  const working = useRef(-1);
  // Names change without the runs doing so.
  const names = useRef(agents);
  names.current = agents;

  useEffect(() => {
    if (!tauri || !activity) return;
    const count = workingAgents(activity.runs);
    if (count !== working.current) {
      working.current = count;
      runsWorking(count).catch((error: unknown) => console.error('The tray was not told.', error));
    }
    const ended = endedSince(seen.current, activity.runs);
    seen.current = new Map(activity.runs.map(({ id, state }) => [id, state]));
    for (const run of ended) {
      const thread = activity.threads.find(({ id }) => id === run.threadId);
      if (!thread || !isNotable(thread)) continue;
      void tell(run);
    }

    async function tell(run: RunView) {
      try {
        const held = client.getQueryData<ThreadData>(keys.thread(gatewayUrl, run.threadId));
        const messages =
          held?.messages ?? (await listMessages(gatewayUrl, run.threadId, null)).items;
        const left = leftBy(run, messages);
        const name = names.current.find(({ id }) => id === run.agentId)?.name;
        if (left && name)
          await runEnded({
            runId: run.id,
            agentId: run.agentId,
            name,
            threadId: run.threadId,
            ...left,
          });
      } catch (error) {
        console.error('A run that ended was not told to the host.', error);
      }
    }
  }, [tauri, activity, client, gatewayUrl]);
}
