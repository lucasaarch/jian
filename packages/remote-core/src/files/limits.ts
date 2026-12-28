/**
 * The contract's constants, copied because the published worker validates without importing Zod.
 * tests/files.test.ts compares every value here with packages/contracts so they cannot drift.
 */
export const FILES_CAPABILITY = 'files-v1';
export const MAX_TEXT = 400_000;
export const RESULT_BYTES = 12_000_000;
export const MAX_FIND_CHARS = 200_000;
export const MAX_SEARCH_CHARS = 60_000;
export const MAX_READ_BYTES = 20 * 1024 * 1024;
export const MAX_GIT_BYTES = 2_000_000;
