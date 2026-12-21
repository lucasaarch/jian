/** Shared bound for JSON results returned from tools. */
export const toolResultByteLimit = 64_000;

export function fitsToolResultLimit(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value ?? null)) <= toolResultByteLimit;
}
