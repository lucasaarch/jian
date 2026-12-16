/** Classifies provider failures before a durable turn decides when to try again. */
import { APICallError, EmptyResponseBodyError, InvalidResponseDataError, RetryError } from 'ai';
import { ProviderResponseError } from '#gateway/features/providers/transport.js';

/** A request accepted by the provider lost its stream before a terminal event. */
export class InferenceStreamInterrupted extends Error {}

/** Safe diagnostic fields for provider failures; never include prompts, headers, or bodies. */
export function inferenceFailureDetails(error: unknown) {
  const failure = RetryError.isInstance(error) ? error.lastError : error;
  const value = typeof failure === 'object' && failure !== null ? failure : undefined;
  const cause = failure instanceof Error ? failure.cause : undefined;
  const message = failure instanceof Error ? failure.message : String(failure);
  const status =
    value && 'status' in value && typeof value.status === 'number'
      ? value.status
      : value && 'statusCode' in value && typeof value.statusCode === 'number'
        ? value.statusCode
        : undefined;

  return {
    errorName: failure instanceof Error ? failure.name : typeof failure,
    errorMessage: sanitizeProviderMessage(message),
    ...(cause instanceof Error && {
      causeName: cause.name,
      causeMessage: sanitizeProviderMessage(cause.message),
    }),
    ...(status !== undefined && { providerStatus: status }),
    ...(value && 'code' in value && typeof value.code === 'string' && { providerCode: value.code }),
    ...(value && 'type' in value && typeof value.type === 'string' && { providerType: value.type }),
    ...(APICallError.isInstance(failure) && { retryable: failure.isRetryable }),
  };
}

function sanitizeProviderMessage(message: string) {
  return message
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/gi,
      '[redacted credential]',
    )
    .replace(
      /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization)\s*[:=]\s*)["']?[^\s,;"'&}]+/gi,
      '$1[redacted]',
    )
    .slice(0, 600);
}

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
