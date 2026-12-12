import { z } from 'zod';
import { FLASH_HOURS, MEMORY_CONTENT_LIMIT, MEMORY_KEY_PATTERN } from './memory.js';

export const memoryKey = z.string().regex(MEMORY_KEY_PATTERN);
const version = z.number().int().max(2_147_483_647);
export const savedVersion = version.min(1);
const noNullByte = (value: string) => !value.includes('\0');
export const memoryQueryText = z.string().trim().max(200).refine(noNullByte);
export const memoryKind = z.enum(['permanent', 'flash']);
export const memoryWrite = z.strictObject({
  content: z.string().min(1).max(MEMORY_CONTENT_LIMIT).regex(/\S/u).refine(noNullByte),
  expectedVersion: version.min(0),
  flash: z.boolean().optional(),
  expiresInHours: z.number().int().min(FLASH_HOURS.min).max(FLASH_HOURS.max).optional(),
});
