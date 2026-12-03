import { useEffect, useRef } from 'react';
import { workingAgents } from '../lib/hostRuns';
import { runsWorking } from '../platform/desktop';
import { useTauri } from './useTauri';
import { useActivity } from './useThreads';

/**
 * Tells the desktop host how many agents are at work, from the runs the client socket brings, for
 * the tray. What a run left is told by the server (`run.left`, see `useLiveThreads`). Nothing in a
 * browser.
 */
export function useHostRuns(gatewayUrl: string) {
  const { tauri } = useTauri();
  const activity = useActivity(gatewayUrl);
  const working = useRef(-1);

  useEffect(() => {
    if (!tauri || !activity) return;
    const count = workingAgents(activity.runs);
    if (count === working.current) return;
    working.current = count;
    runsWorking(count).catch((error: unknown) => console.error('The tray was not told.', error));
  }, [tauri, activity]);
}
