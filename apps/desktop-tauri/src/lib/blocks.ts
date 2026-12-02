import type { AttachmentView, MessageView, SubagentView } from '@jian/protocol';
import { type ArtifactWork, artifactOf } from './artifacts';
import { filesOf } from './files';
import { type MachineChoice, machinesOf } from './machines';
import { isAnswerKey, type Question, questionsOf } from './questions';
import { type ToolUse, textOf } from './thread';

/** What is shown of a conversation, one under the other. */
export type Block =
  | { type: 'system'; id: string; text: string }
  | {
      type: 'person';
      id: string;
      text: string;
      /** The home's owner wrote it, not someone outside through a channel. */
      mine: boolean;
      edited: boolean;
      files: AttachmentView[];
      /** It is text and files: what else it held would be lost if it were written again. */
      plain: boolean;
    }
  | { type: 'text'; id: string; text: string /** The agent that said it. */; agent?: string | null }
  | { type: 'tools'; id: string; uses: ToolUse[] }
  | { type: 'artifact'; id: string; work: ArtifactWork; working: boolean }
  | { type: 'subagent'; id: string; use: ToolUse; subagent: SubagentView }
  | { type: 'question'; id: string; questions: Question[]; answer: string | null }
  | { type: 'machine'; id: string; machines: MachineChoice[]; answer: string | null };

const isOpenQuestion = (block: Block): block is Extract<Block, { type: 'question' | 'machine' }> =>
  (block.type === 'question' || block.type === 'machine') && block.answer === null;

/** What the gateway writes in a thread when a subagent nobody waited for ends. */
const report = /^(?:Report from the|The) subagent in conversation (\S+) /;

/**
 * The messages as blocks. Tools used one after another are one block, however many messages they
 * were written in. `pending` is what the person wrote that is still on its way.
 */
export function blocksOf(
  messages: MessageView[],
  uses: Map<string, ToolUse>,
  subagents: SubagentView[],
  pending: string | undefined,
): Block[] {
  const byCall = new Map(subagents.map((subagent) => [subagent.parentCallId, subagent]));
  const threads = new Set(subagents.map(({ threadId }) => threadId));
  const blocks: Block[] = [];
  const add = (block: Block) => {
    const last = blocks.at(-1);
    if (block.type === 'tools' && last?.type === 'tools') last.uses.push(...block.uses);
    // Changed again at once, it is one thing that was made.
    else if (
      block.type === 'artifact' &&
      last?.type === 'artifact' &&
      last.work.id !== null &&
      block.work.id === last.work.id
    )
      blocks[blocks.length - 1] = {
        ...block,
        id: last.id,
        work: { ...last.work, version: block.work.version ?? last.work.version },
      };
    else blocks.push(block);
  };

  for (const message of messages) {
    const { id, author, parts, deleted, clientKey } = message;
    if (deleted) continue;
    if (author.kind !== 'agent') {
      const text = textOf(message);
      const files = filesOf(parts);
      const reported = author.kind === 'system' ? report.exec(text)?.[1] : undefined;
      // It is in the subagent's own block already.
      if ((!text && files.length === 0) || (reported && threads.has(reported))) continue;
      const system = author.kind === 'system';
      // Whatever a person writes after a question is their answer to it.
      const answered = system ? [] : blocks.filter(isOpenQuestion);
      for (const question of answered) question.answer = text;
      // The card that was answered shows it already.
      if (answered.length > 0 && isAnswerKey(clientKey)) continue;
      if (system) add({ type: 'system', id, text });
      else
        add({
          type: 'person',
          id,
          text,
          mine: author.kind === 'member',
          edited: message.editedAt !== null,
          files,
          plain: parts.every(({ type }) => type === 'text' || type === 'file'),
        });
      continue;
    }
    const text = textOf(message);
    if (text) add({ type: 'text', id, text, agent: author.id });
    for (const part of parts) {
      const use = part.type === 'toolCall' ? uses.get(part.id) : undefined;
      if (!use) continue;
      const block = `${id}:${use.id}`;
      const subagent = byCall.get(use.id);
      const questions =
        use.name === 'ask' && use.outcome !== 'failed' ? questionsOf(use.input) : null;
      const made = artifactOf(use);
      const machines = use.name === 'use_machine' ? machinesOf(use.result) : null;
      if (subagent) add({ type: 'subagent', id: block, use, subagent });
      else if (made)
        add({ type: 'artifact', id: block, work: made, working: use.outcome === 'working' });
      else if (questions) add({ type: 'question', id: block, questions, answer: null });
      else if (machines) add({ type: 'machine', id: block, machines, answer: null });
      else add({ type: 'tools', id: block, uses: [use] });
    }
  }
  if (pending) for (const question of blocks.filter(isOpenQuestion)) question.answer = pending;
  return blocks;
}

/** Whether the conversation stands at a question nobody answered yet. */
export const isAsking = (blocks: Block[]) => blocks.some(isOpenQuestion);
