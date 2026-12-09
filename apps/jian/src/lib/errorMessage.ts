/** Turns unknown startup errors into text that can be shown in the gateway screen. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' && error.trim() ? error : 'The gateway setup could not be read.';
}
