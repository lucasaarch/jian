import { useEffect, useState } from 'react';
import { machineSet, machineStart, onMachineChanged, type Standing } from '../platform/desktop';
import { issueMachine } from '../platform/machinesApi';
import { useTauri } from './useTauri';

// One registration per gateway at a time: a second mount (StrictMode, a reconnect) waits for the
// first instead of issuing a second machine for this computer.
const starting = new Map<string, Promise<Standing>>();

/** Runs the host's machine on `gatewayUrl`, issuing it first when the host has none for it. */
async function standOn(gatewayUrl: string, standing: Standing): Promise<Standing> {
  if (standing.state !== 'register') return standing;
  const { machine, token } = await issueMachine(gatewayUrl, standing.name);
  return machineSet({ gatewayUrl, machineId: machine.id, token });
}

function once(gatewayUrl: string, first: () => Promise<Standing>): Promise<Standing> {
  let started = starting.get(gatewayUrl);
  if (!started) {
    started = first()
      .then((standing) => standOn(gatewayUrl, standing))
      .finally(() => starting.delete(gatewayUrl));
    starting.set(gatewayUrl, started);
  }
  return started;
}

/**
 * Makes this computer a machine of the gateway the desktop app is signed in to, and says which one
 * it is. Nothing in a browser, nor on a gateway on this computer.
 */
export function useThisMachine(gatewayUrl: string, server: boolean): string | null {
  const { tauri } = useTauri();
  const [machineId, setMachineId] = useState<string | null>(null);

  useEffect(() => {
    if (!tauri || !server) return;
    let active = true;
    const settle = (standing: Standing) => {
      if (active) setMachineId(standing.state === 'running' ? standing.machineId : null);
    };
    const failed = (error: unknown) =>
      console.error('This computer could not become a machine of the gateway.', error);
    void once(gatewayUrl, () => machineStart(gatewayUrl)).then(settle, failed);
    // The gateway refused the machine's token: once, the host asks to register it again.
    const stop = onMachineChanged((standing) => {
      if (standing.state === 'register')
        void once(gatewayUrl, async () => standing).then(settle, failed);
      else settle(standing);
    });
    return () => {
      active = false;
      void stop.then((unlisten) => unlisten());
    };
  }, [tauri, server, gatewayUrl]);

  return machineId;
}
