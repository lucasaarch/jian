import { z } from 'zod';
import {
  gatewayEventActions,
  gatewayEventResources,
  gatewayRunNotices,
} from '../../../core/events/gateway-events.js';

const cursor = z.string().regex(/^(0|[1-9][0-9]*)$/);

export const gatewayEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), cursor }),
  z.object({ type: z.literal('reset'), cursor }),
  z.object({
    type: z.literal('change'),
    cursor,
    resource: z.enum(gatewayEventResources),
    action: z.enum(gatewayEventActions),
    id: z.uuid().optional(),
    agentId: z.uuid().optional(),
    notice: z.enum(gatewayRunNotices).optional(),
  }),
]);
