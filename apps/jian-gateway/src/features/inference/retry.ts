/** Classifies provider failures before a durable turn decides when to try again. */
import { APICallError, EmptyResponseBodyError, InvalidResponseDataError, RetryError } from 'ai';
import { ProviderResponseError } from '#gateway/features/providers/transport.js';

/** A request accepted by the provider lost its stream before a terminal event. */
export class InferenceStreamInterrupted extends Error {}

const transportErrors = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const temporaryStreamErrors = new Set([
  'api_error',
  'internal_server_error',
  'overloaded_error',
  'rate_limit_error',
  'rate_limit_exceeded',
  'server_error',
  'service_unavailable',
]);

function isTransportError(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    transportErrors.has(error.code)
  );
}

function retryAfterMs(headers?: Record<string, string>) {
  const milliseconds = Number(headers?.['retry-after-ms'] ?? NaN);
  if (Number.isSafeInteger(milliseconds) && milliseconds >= 0) return milliseconds;

  const retryAfter = headers?.['retry-after'];
  if (!retryAfter) return 0;
  const seconds = Number(retryAfter);
  const delayMs = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
  return Number.isSafeInteger(delayMs) ? Math.max(0, delayMs) : 0;
}

function isTemporaryStreamError(error: unknown) {
  if (typeof error !== 'object' || error === null) return false;

  // Some compatible providers send an error object inside a successful SSE response.
  return (
    ('type' in error && typeof error.type === 'string' && temporaryStreamErrors.has(error.type)) ||
    ('code' in error && typeof error.code === 'string' && temporaryStreamErrors.has(error.code))
  );
}

/** Return the provider's minimum wait, zero for ordinary backoff, or undefined for a terminal failure. */
export function inferenceRetryDelay(error: unknown): number | undefined {
  const failure = RetryError.isInstance(error) ? error.lastError : error;
  if (APICallError.isInstance(failure) && failure.isRetryable) {
    return retryAfterMs(failure.responseHeaders);
  }
  if (failure instanceof ProviderResponseError) {
    const { status } = failure;
    return status === 408 || status === 429 || status >= 500 ? 0 : undefined;
  }

  // The OpenAI-compatible adapter wraps an EOF without a terminal frame as missing response data.
  if (
    failure instanceof InferenceStreamInterrupted ||
    EmptyResponseBodyError.isInstance(failure) ||
    (InvalidResponseDataError.isInstance(failure) && failure.data === undefined) ||
    (failure instanceof Error && failure.name === 'TimeoutError') ||
    isTemporaryStreamError(failure) ||
    isTransportError(failure) ||
    (failure instanceof Error && isTransportError(failure.cause))
  ) {
    return 0;
  }
}
