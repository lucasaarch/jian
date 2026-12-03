import type { DeviceSummary, MachineSummary } from '@jian/protocol';
import { ask } from './gatewaySocket';

/** A machine, and the token its worker connects with. The gateway shows it this once. */
export interface MachineToken {
  machine: MachineSummary;
  token: string;
}

const unexpected = () => new Error('The gateway gave an answer to something else.');

export async function listMachines(gatewayUrl: string): Promise<MachineSummary[]> {
  const machines: MachineSummary[] = [];
  let cursor: string | null = null;
  do {
    const page = await ask(gatewayUrl, { method: 'listMachines', cursor, limit: 100 });
    if (page.type !== 'machines') throw unexpected();
    machines.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return machines;
}

async function tokenOf(
  gatewayUrl: string,
  request: Parameters<typeof ask>[1],
): Promise<MachineToken> {
  const answer = await ask(gatewayUrl, request);
  if (answer.type !== 'machineToken') throw unexpected();
  return { machine: answer.machine, token: answer.token };
}

export const issueMachine = (gatewayUrl: string, name: string) =>
  tokenOf(gatewayUrl, { method: 'issueMachine', name });

/** A new token for the machine. The one it has stops working at once. */
export const rotateMachine = (gatewayUrl: string, id: string) =>
  tokenOf(gatewayUrl, { method: 'rotateMachine', id });

export async function revokeMachine(gatewayUrl: string, id: string): Promise<void> {
  const answer = await ask(gatewayUrl, { method: 'revokeMachine', id });
  if (answer.type !== 'machine') throw unexpected();
}

/** The phones paired with the gateway, revoked ones included. */
export async function listDevices(gatewayUrl: string): Promise<DeviceSummary[]> {
  const devices: DeviceSummary[] = [];
  let cursor: string | null = null;
  do {
    const page = await ask(gatewayUrl, { method: 'listDevices', cursor, limit: 100 });
    if (page.type !== 'devices') throw unexpected();
    devices.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return devices;
}

/** Cuts a phone off for good: its token stops working. */
export async function revokeDevice(gatewayUrl: string, id: string): Promise<void> {
  const answer = await ask(gatewayUrl, { method: 'revokeDevice', id });
  if (answer.type !== 'device') throw unexpected();
}
