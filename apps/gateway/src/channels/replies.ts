import type { RunApproval, RunQuestion } from '@jian/contracts';
import { numberedChoices } from '../agent/ask-user.js';
import type { Judge } from '../decisions/service.js';

/** A chat reply is waiting on this answer; past it the gateway reads the words itself. */
const TIMEOUT_MS = 1500;
/** Jev's reading must reach this probability, or the reply is taken for what it literally says. */
const THRESHOLD = 0.6;
const REPLY_CHARS = 2000;

/** Case, accents and the punctuation people end a word with are not what decides a reply. */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[.!?,;:]+$/u, '')
    .trim();
}

export function approvalMessage(approval: RunApproval) {
  const { title, detail, confirmLabel } = approval;
  return {
    text: [
      'I need your approval to continue.',
      [title, detail].filter(Boolean).join('\n'),
      `Reply yes to ${confirmLabel}, or no to stop.`,
    ].join('\n\n'),
    options: [confirmLabel, 'no'],
  };
}

export function questionMessage(question: RunQuestion): string {
  return [question.prompt, numberedChoices(question).join('\n')].filter(Boolean).join('\n\n');
}

function statedDecision(
  approval: Pick<RunApproval, 'confirmLabel'>,
  reply: string,
): 'approve' | 'reject' | undefined {
  const said = fold(reply);
  // A button label must never turn an explicit refusal into approval.
  if (['no', 'n', 'reject', 'nao'].includes(said)) return 'reject';
  if (['yes', 'y', 'approve', 'ok', 'sim', 's', fold(approval.confirmLabel)].includes(said)) {
    return 'approve';
  }
  return undefined;
}

/** Only a clear approval can authorize the action. Preserve ambiguous replies as notes. */
export async function readApprovalReply(
  judge: Judge | undefined,
  approval: RunApproval,
  reply: string,
): Promise<{ decision: 'approve' | 'reject'; note?: string }> {
  const stated = statedDecision(approval, reply);
  if (stated) return { decision: stated };

  const answers = await judge?.(
    {
      action: { title: approval.title, detail: approval.detail },
      reply: reply.slice(0, REPLY_CHARS),
    },
    {
      decision: {
        type: 'choice',
        instructions:
          'An assistant asked a person to approve `action` and they wrote `reply`. What does the reply decide?',
        criteria: {
          approve: 'It clearly allows the action to go ahead as described.',
          reject: 'It refuses the action or asks for it not to happen.',
          other: 'It does neither: a question, a change to the action, or something else.',
        },
      },
    },
    { use: 'replies', timeoutMs: TIMEOUT_MS },
  );
  const read = answers?.decision;

  if (
    read?.type === 'choice' &&
    (read.choice === 'approve' || read.choice === 'reject') &&
    (read.probabilities[read.choice] ?? 0) >= THRESHOLD
  ) {
    return read.choice === 'approve'
      ? { decision: 'approve' }
      : { decision: 'reject', note: reply };
  }

  return { decision: 'reject', note: reply };
}

/**
 * The choice a reply to a question names: its number, or in other words through Jev. A reply
 * that names none is the answer as written.
 */
export async function readQuestionReply(
  judge: Judge | undefined,
  question: RunQuestion,
  reply: string,
): Promise<string> {
  const choices = question.choices ?? [];
  if (!choices.length) return reply;

  const number = /^\s*(\d{1,2})\s*[.)]?\s*$/.exec(reply);
  const picked = number ? choices[Number(number[1]) - 1] : undefined;
  if (picked) return picked;

  const exact = choices.find((choice) => fold(choice) === fold(reply));
  if (exact) return exact;

  const answers = await judge?.(
    { question: question.prompt, reply: reply.slice(0, REPLY_CHARS) },
    {
      choice: {
        type: 'choice',
        instructions:
          'A person was asked `question` and wrote `reply`. Which option did they pick?',
        criteria: {
          ...Object.fromEntries(choices.map((choice, index) => [`c${index}`, choice])),
          other: 'None of the options: they wrote something else.',
        },
      },
    },
    { use: 'replies', timeoutMs: TIMEOUT_MS },
  );
  const read = answers?.choice;

  if (
    read?.type === 'choice' &&
    read.choice.startsWith('c') &&
    (read.probabilities[read.choice] ?? 0) >= THRESHOLD
  ) {
    return choices[Number(read.choice.slice(1))] ?? reply;
  }

  return reply;
}
