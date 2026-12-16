/**
 * Controls a live call from the Jian conversation delegated by that call.
 * Catalog inclusion and execution both check the tenant, agent and conversation
 * so a saved or stale tool call cannot affect a different active session.
 */
import { z } from 'zod';
import { defineTool, type ToolContext } from '#gateway/features/runtime/tools.js';
import { findLiveSessionForConversation, hasLiveSessionForConversation } from './registry.js';

const endCall = defineTool(
  'end_live_call',
  'End the live voice call attached to this conversation. Use only when the caller asks to hang up or the call is clearly finished.',
  z.strictObject({}),
  true,
  async (context) => {
    const session = findLiveSessionForConversation(
      context.tenantId,
      context.agentId,
      context.conversationId,
    );
    const ended = await session?.finish();
    return ended
      ? { ended: true, conversationId: ended.conversationId }
      : { ended: false, message: 'There is no active live call in this conversation.' };
  },
);

/** Advertise call control only while this conversation owns an active call. */
export function liveVoiceTools(context: ToolContext) {
  return hasLiveSessionForConversation(context.tenantId, context.agentId, context.conversationId)
    ? [endCall]
    : [];
}
