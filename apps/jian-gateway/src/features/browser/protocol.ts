/** Browser commands carried by conversation events for the Desktop Inspector. */
import { z } from 'zod';

export const browserCommandSchema = z.discriminatedUnion('tool', [
  z.object({
    tool: z.literal('browser_open'),
    input: z.object({
      address: z.string().trim().min(1).max(8192).optional(),
      newTab: z.boolean().optional(),
      tabId: z.string().max(128).optional(),
    }),
  }),
  z.object({
    tool: z.literal('browser_snapshot'),
    input: z.object({
      interactive: z.boolean().optional(),
      filter: z.string().min(1).max(200).optional(),
      offset: z.number().int().min(0).max(1_000_000).optional(),
    }),
  }),
  z.object({
    tool: z.literal('browser_act'),
    input: z.object({
      action: z.enum([
        'click',
        'hover',
        'fill',
        'select',
        'press',
        'scroll',
        'back',
        'forward',
        'reload',
      ]),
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
    }),
  }),
]);
