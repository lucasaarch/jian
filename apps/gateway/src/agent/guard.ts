import type { RunApproval } from '@jian/contracts';

/** A lost response to a mutating MCP call may leave its external effects unknown. */
export function mcpActionKind(tool: unknown): 'service' | undefined {
  const annotations = (tool as { metadata?: { annotations?: { readOnlyHint?: unknown } } })
    ?.metadata?.annotations;

  return annotations?.readOnlyHint === true ? undefined : 'service';
}

/** The call that parked a run, as the agent made it. */
export type PausedCall = {
  toolName: 'share_knowledge';
  toolCallId: string;
  kind: 'message';
  input: unknown;
};

/** Thrown from a guarded action so the runtime parks the run instead of failing the tool. */
export class ApprovalPause extends Error {
  constructor(readonly call: PausedCall) {
    super('Waiting for approval');
    this.name = 'ApprovalPause';
  }
}

const REQUEST_CHARS = 4000;

/** The call as JSON, cut where it would outgrow the record; never parsed back. */
export function requestText(input: unknown): string {
  const text = JSON.stringify(input ?? null, null, 2) ?? 'null';

  return text.length > REQUEST_CHARS ? `${text.slice(0, REQUEST_CHARS - 1)}…` : text;
}

/** The approval as a line of history: what the conversation shows wherever there is no card. */
export function approvalText(approval: Pick<RunApproval, 'title' | 'detail'>): string {
  return [`Waiting for approval: ${approval.title}`, approval.detail].filter(Boolean).join('\n');
}

const RESULT_CHARS = 6000;

/**
 * The turn a decision starts. An approved call has already run when the model reads this, and
 * its result is handed over beside it; the model is told so, so it does not ask or run it again.
 */
export function approvalResumePrompt(approval: RunApproval): string {
  const who = approval.decidedBy === 'contact' ? 'They' : 'The owner';

  return approval.decision === 'approved'
    ? [
        `${who} approved the action you asked to take: ${approval.title}.`,
        'It has already run, exactly as you called it; its result follows. Continue the work from it. Do not ask again and do not run it a second time.',
      ].join('\n')
    : [
        `${who} rejected the action you asked to take: ${approval.title}.`,
        'It did not run. Do not try it another way without asking.',
        ...(approval.note ? [`What they said: ${approval.note}`] : []),
      ].join('\n');
}

/** The approved call's outcome, as the model reads it, cut to a size a turn can carry. */
export function approvedOutcome(outcome: unknown): string {
  const text = JSON.stringify(outcome ?? null) ?? 'null';
  const bounded = text.length > RESULT_CHARS ? `${text.slice(0, RESULT_CHARS - 1)}…` : text;

  return `Result of the approved action:\n${bounded}`;
}
