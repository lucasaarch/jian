import type { CreateAgentResponse } from '@jian/protocol';
import { useCallback, useState } from 'react';
import type { GatewayConnection } from '../../../shared/desktop';

type Phase =
  | { name: 'shell'; entering: boolean }
  | { name: 'creating'; gateway: GatewayConnection }
  | { name: 'arrival'; gatewayId: string; agent: CreateAgentResponse };

interface Scene {
  act: number;
  phase: Phase;
}

/** An act owns the shared face and name while they travel from creation through arrival. */
export function useWorkspaceCreation() {
  const [scene, setScene] = useState<Scene>({ act: 0, phase: { name: 'shell', entering: false } });
  const start = useCallback((gateway: GatewayConnection) => {
    setScene((current) =>
      current.phase.name === 'shell'
        ? { act: current.act + 1, phase: { name: 'creating', gateway } }
        : current,
    );
  }, []);

  return {
    ...scene,
    start,
    cancel() {
      setScene((current) =>
        current.phase.name === 'creating'
          ? { act: current.act + 1, phase: { name: 'shell', entering: false } }
          : current,
      );
    },
    arrive(gatewayId: string, agent: CreateAgentResponse) {
      setScene((current) =>
        current.phase.name === 'creating'
          ? { ...current, phase: { name: 'arrival', gatewayId, agent } }
          : current,
      );
    },
    finish() {
      setScene((current) =>
        current.phase.name === 'arrival'
          ? { ...current, phase: { name: 'shell', entering: true } }
          : current,
      );
    },
  };
}
