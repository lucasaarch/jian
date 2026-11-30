/** A machine an agent could work on, as it was when it asked. */
export interface MachineChoice {
  id: string;
  name: string;
  kind: 'computer' | 'cloud' | 'connected';
  os: string | null;
  current: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** What an agent that asked where to work had to choose from, or nothing when it did not ask. */
export function machinesOf(result: string | null): MachineChoice[] | null {
  let read: unknown;
  try {
    read = JSON.parse(result ?? '');
  } catch {
    return null;
  }
  const listed = isRecord(read) && isText(read.asked) ? read.machines : null;
  if (!Array.isArray(listed)) return null;
  const machines = listed.flatMap((item: unknown): MachineChoice[] => {
    if (!isRecord(item) || !isText(item.id) || !isText(item.name)) return [];
    const kind = item.kind === 'computer' || item.kind === 'cloud' ? item.kind : 'connected';
    const os = isText(item.os) ? item.os : null;
    return [{ id: item.id, name: item.name, kind, os, current: item.current === true }];
  });
  return machines.length > 1 ? machines : null;
}

/** The person's answer, as a message. */
export const workOn = ({ name }: MachineChoice) => `Work on ${name}.`;

const systems: Record<string, string> = { macos: 'macOS', windows: 'Windows', linux: 'Linux' };
const kinds = {
  computer: 'The computer Jian runs on',
  cloud: 'In the cloud',
  connected: 'Connected',
};

export const machineDetail = ({ kind, os }: MachineChoice) =>
  [kinds[kind], os ? (systems[os] ?? os) : null].filter(Boolean).join(', ');
