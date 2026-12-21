/** Input contracts shared by model tools and the Inspector commands carried in conversation events. */
import { z } from 'zod';

export const browserOpenInput = z.object({
  address: z.string().trim().min(1).max(8192).optional(),
  newTab: z.boolean().optional(),
  tabId: z.string().max(128).optional(),
});
export const browserSnapshotInput = z.object({
  interactive: z.boolean().optional(),
  filter: z.string().min(1).max(200).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
});
const pageActionFields = {
  ref: z.string().min(1).max(64).optional(),
  text: z.string().max(8000).optional(),
  key: z
    .enum([
      'Enter',
      'Tab',
      'Escape',
      'Space',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Backspace',
    ])
    .optional(),
  direction: z.enum(['up', 'down']).optional(),
};
const ref = z.string().min(1).max(64);
const text = z.string().max(8000);
const key = z.enum([
  'Enter',
  'Tab',
  'Escape',
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Backspace',
]);
const direction = z.enum(['up', 'down']);
const navigationAction = z.enum(['back', 'forward', 'reload']);
const clickAction = z.strictObject({
  ...pageActionFields,
  action: z.enum(['click', 'hover']),
  ref,
});
const fillAction = z.strictObject({
  ...pageActionFields,
  action: z.enum(['fill', 'select']),
  ref,
  text,
});
const pressAction = z.strictObject({ ...pageActionFields, action: z.literal('press'), ref, key });
const scrollAction = z.strictObject({
  ...pageActionFields,
  action: z.literal('scroll'),
  direction,
});
const pageAction = z.discriminatedUnion('action', [
  clickAction,
  fillAction,
  pressAction,
  scrollAction,
]);

export const browserActInput = z.discriminatedUnion('action', [
  clickAction,
  fillAction,
  pressAction,
  scrollAction,
  z.strictObject({ ...pageActionFields, action: navigationAction }),
]);
export const browserActionsInput = z.strictObject({
  actions: z.array(pageAction).min(1).max(8),
});

export const browserCommandSchema = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('browser_open'), input: browserOpenInput }),
  z.object({ tool: z.literal('browser_snapshot'), input: browserSnapshotInput }),
  z.object({ tool: z.literal('browser_act'), input: browserActInput }),
  z.object({ tool: z.literal('browser_actions'), input: browserActionsInput }),
]);

export type BrowserCommand = z.infer<typeof browserCommandSchema>;
