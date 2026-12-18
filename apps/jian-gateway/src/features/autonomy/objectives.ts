/**
 * Objective writes are agent tools. Taking the parent run lock fences a
 * superseded worker and prevents a late tool from reopening a stopped turn.
 * The objective itself belongs to the conversation so it remains visible
 * between turns, including on another Gateway replica.
 */
import { db } from '#gateway/database/default.js';
import { lockWritableTurn, type OwnedTurn } from '#gateway/features/conversations/turn-state.js';
import { conversationObjectives as objectives } from '#gateway/schema.js';
import { objectiveScope, readObjective } from './control.js';
import { sanitizeObjectiveText } from './objective-text.js';

export function setObjective(turn: OwnedTurn, text: string) {
  const goal = sanitizeObjectiveText(text);
  if (!goal)
    return Promise.resolve({ error: 'Enter a short objective, without terminal output or logs.' });

  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, turn))) return { error: 'This turn has ended.' };

    await tx
      .insert(objectives)
      .values({
        tenantId: turn.tenantId,
        agentId: turn.agentId,
        conversationId: turn.conversationId,
        text: goal,
      })
      .onConflictDoUpdate({
        target: objectives.conversationId,
        set: { text: goal, status: 'active', note: null, continuations: 0 },
      });
    return { objective: await readObjective(tx, turn) };
  });
}

export function closeObjective(
  turn: OwnedTurn,
  status: 'blocked' | 'completed' | 'cancelled',
  note: string,
) {
  return db.transaction(async (tx) => {
    if (!(await lockWritableTurn(tx, turn))) return { error: 'This turn has ended.' };

    const current = await readObjective(tx, turn);
    if (current?.status !== 'active') return { error: 'There is no active objective.' };
    await tx.update(objectives).set({ status, note }).where(objectiveScope(turn));
    return { objective: await readObjective(tx, turn) };
  });
}
