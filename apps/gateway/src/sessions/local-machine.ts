/** Historical id the desktop assigned to This computer on this gateway. */
let localMachineId: string | undefined;

export function setLocalMachineId(id: string | null | undefined) {
  localMachineId = id ?? undefined;
}

export function getLocalMachineId() {
  return localMachineId;
}

export function isLocalMachineId(id: string | null | undefined) {
  return Boolean(id && localMachineId && id === localMachineId);
}

export function sessionMachineId(id: string | null | undefined) {
  return isLocalMachineId(id) ? undefined : (id ?? undefined);
}
