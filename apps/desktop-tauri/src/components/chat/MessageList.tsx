import type { AgentSummary, SubagentView } from '@jian/protocol';
import { RotateCw } from 'lucide-react';
import type { Block } from '../../lib/blocks';
import type { MachineChoice } from '../../lib/machines';
import { isAnswerKey } from '../../lib/questions';
import type { Outgoing } from '../../stores/chatStore';
import { MachineQuestion } from './MachineQuestion';
import { Markdown } from './Markdown';
import { Question } from './Question';
import { SubagentCard } from './SubagentCard';
import { ToolGroup } from './ToolGroup';

const bubble =
  'w-fit max-w-[85%] justify-self-end rounded-3xl bg-glass-press px-4 py-2 text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]';

/** What can be done from within a conversation. */
export interface ConversationActions {
  onRetry: (outgoing: Outgoing) => void;
  onAnswer: (text: string) => void;
  onChooseMachine: (machine: MachineChoice) => void;
  onOpenSubagent: (subagent: SubagentView) => void;
  onStopSubagent: (subagent: SubagentView) => void;
}

function Piece({
  block,
  agent,
  actions,
}: {
  block: Block;
  agent: Pick<AgentSummary, 'name' | 'avatar'>;
  actions: ConversationActions;
}) {
  switch (block.type) {
    case 'person':
      return <p className={bubble}>{block.text}</p>;
    case 'system':
      return (
        <p className="mx-auto max-w-lg text-center text-xs leading-relaxed whitespace-pre-line text-muted [overflow-wrap:anywhere]">
          {block.text}
        </p>
      );
    case 'text':
      return <Markdown text={block.text} />;
    case 'tools':
      return <ToolGroup uses={block.uses} />;
    case 'subagent':
      return (
        <SubagentCard
          agent={agent}
          subagent={block.subagent}
          onOpen={() => actions.onOpenSubagent(block.subagent)}
          onStop={() => actions.onStopSubagent(block.subagent)}
        />
      );
    case 'question':
      return (
        <Question questions={block.questions} answer={block.answer} onAnswer={actions.onAnswer} />
      );
    case 'machine':
      return (
        <MachineQuestion
          machines={block.machines}
          answer={block.answer}
          onAnswer={actions.onChooseMachine}
        />
      );
  }
}

/** What was said and done, what is being said, and what is on its way. */
export function MessageList({
  agent,
  blocks,
  arrived,
  outgoing,
  speech,
  actions,
}: {
  agent: Pick<AgentSummary, 'name' | 'avatar'>;
  blocks: Block[];
  /** The keys of the messages the gateway has. */
  arrived: Set<string | null>;
  outgoing: Outgoing[];
  speech: string;
  actions: ConversationActions;
}) {
  return (
    <div role="log" aria-label="Conversation" className="grid grid-cols-1 gap-5">
      {blocks.map((block) => (
        <Piece key={block.id} block={block} agent={agent} actions={actions} />
      ))}
      {speech.trim() ? <Markdown text={speech.trimStart()} /> : null}
      {outgoing
        // An answer on its way is in its card; one that could not go is here, to be sent again.
        .filter(
          ({ clientKey, error }) =>
            !arrived.has(clientKey) && (error !== null || !isAnswerKey(clientKey)),
        )
        .map((item) => (
          <div key={item.clientKey} className="grid gap-1">
            <p className={`${bubble} ${item.error ? '' : 'opacity-60'}`}>{item.text}</p>
            {item.error ? (
              <p role="alert" className="flex items-center justify-end gap-2 text-xs text-bad">
                {item.error}
                <button
                  type="button"
                  className="flex items-center gap-1 rounded-full px-2 py-1 text-ink hover:bg-glass-hover"
                  onClick={() => actions.onRetry(item)}
                >
                  <RotateCw size={12} aria-hidden="true" /> Send again
                </button>
              </p>
            ) : null}
          </div>
        ))}
    </div>
  );
}
