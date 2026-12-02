import type { AgentSummary, SubagentView } from '@jian/protocol';
import { RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Block } from '../../lib/blocks';
import type { MachineChoice } from '../../lib/machines';
import { isAnswerKey } from '../../lib/questions';
import type { Outgoing, Speech } from '../../stores/chatStore';
import { ArtifactCard } from '../artifacts/ArtifactCard';
import { FileList } from './FileList';
import { MachineQuestion } from './MachineQuestion';
import { bubble, OwnMessage } from './OwnMessage';
import { Question } from './Question';
import { Spoken } from './Spoken';
import { SubagentCard } from './SubagentCard';
import { ToolGroup } from './ToolGroup';

/** Room before one, by what is before it: what goes together stands together. */
function room(before: Block['type'] | undefined, kind: Block['type']) {
  if (!before) return '';
  if (before === 'person' && kind === 'person') return 'mt-1.5';
  const agents = (type: Block['type']) => type === 'text' || type === 'tools';
  if (agents(before) && agents(kind)) return before === kind ? 'mt-3' : 'mt-1.5';
  return 'mt-5';
}

function Unsent({
  gatewayUrl,
  threadId,
  item,
  onRetry,
}: {
  gatewayUrl: string;
  threadId: string;
  item: Outgoing;
  onRetry: () => void;
}) {
  return (
    <div className="grid gap-1">
      <FileList gatewayUrl={gatewayUrl} threadId={threadId} files={item.files} />
      {item.text ? (
        <p className={`${bubble} ${item.error ? '' : 'opacity-60'}`}>{item.text}</p>
      ) : null}
      {item.error ? (
        <p role="alert" className="flex items-center justify-end gap-2 text-xs text-bad">
          {item.error}
          <button
            type="button"
            className="flex items-center gap-1 rounded-full px-2 py-1 text-ink hover:bg-glass-hover"
            onClick={onRetry}
          >
            <RotateCw size={12} aria-hidden="true" /> Send again
          </button>
        </p>
      ) : null}
    </div>
  );
}

/** What can be done from within a conversation. */
export interface ConversationActions {
  onRetry: (outgoing: Outgoing) => void;
  onAnswer: (text: string) => void;
  onChooseMachine: (machine: MachineChoice) => Promise<void>;
  onOpenArtifact: (artifactId: string) => void;
  onEdit: (messageId: string, text: string) => Promise<unknown>;
  onDelete: (messageId: string) => Promise<unknown>;
  onOpenSubagent: (subagent: SubagentView) => void;
  onStopSubagent: (subagent: SubagentView) => void;
}

function Piece({
  gatewayUrl,
  threadId,
  block,
  agent,
  account,
  working,
  actions,
}: {
  gatewayUrl: string;
  threadId: string;
  block: Exclude<Block, { type: 'text' }>;
  agent: Pick<AgentSummary, 'name' | 'avatar'>;
  account: string | null;
  working: boolean;
  actions: ConversationActions;
}) {
  switch (block.type) {
    case 'person':
      return (
        <OwnMessage
          text={block.text}
          edited={block.edited}
          // What it works on stays as it read it until it is done, or stopped.
          canEdit={!working && block.plain && account !== null && block.author === account}
          canDelete={!working && account !== null && block.author === account}
          agentName={agent.name}
          onEdit={(text) => actions.onEdit(block.id, text)}
          onDelete={() => actions.onDelete(block.id)}
        >
          {block.files.length > 0 ? (
            <FileList gatewayUrl={gatewayUrl} threadId={threadId} files={block.files} />
          ) : null}
        </OwnMessage>
      );
    case 'system':
      return (
        <p className="mx-auto max-w-lg text-center text-xs leading-relaxed whitespace-pre-line text-muted [overflow-wrap:anywhere]">
          {block.text}
        </p>
      );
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
    case 'artifact':
      return (
        <ArtifactCard
          gatewayUrl={gatewayUrl}
          work={block.work}
          working={block.working}
          onOpen={actions.onOpenArtifact}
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
  gatewayUrl,
  threadId,
  agent,
  speakers,
  blocks,
  arrived,
  outgoing,
  speech,
  voiced,
  account,
  working,
  onWriting,
  actions,
}: {
  gatewayUrl: string;
  threadId: string;
  agent: Pick<AgentSummary, 'name' | 'avatar'>;
  /** In a group, the agents: what each says is headed with its name. */
  speakers?: AgentSummary[];
  blocks: Block[];
  /** The keys of the messages the gateway has. */
  arrived: Set<string | null>;
  outgoing: Outgoing[];
  /** What is being said and is no message yet. */
  speech: Speech | undefined;
  /** The keys of what was heard as it was said, by the message it became. */
  voiced: Record<string, string>;
  /** The account the panel acts as: what it wrote, it may change. */
  account: string | null;
  /** The agent is at work. */
  working: boolean;
  /** Words of it are coming in, or no longer are. */
  onWriting: (writing: boolean) => void;
  actions: ConversationActions;
}) {
  const items: { key: string; kind: Block['type']; shown: ReactNode }[] = blocks.map(
    (block, at) => ({
      // What was heard as it was said goes on being written where it was.
      key: voiced[block.id] ?? block.id,
      kind: block.type,
      shown:
        block.type === 'text' ? (
          <>
            {speakers &&
            !(
              blocks[at - 1]?.type === 'text' &&
              (blocks[at - 1] as typeof block).agent === block.agent
            ) ? (
              <p className="pb-1 text-xs text-muted select-none">
                {speakers.find(({ id }) => id === block.agent)?.name}
              </p>
            ) : null}
            <Spoken text={block.text} writing={false} onWriting={onWriting} />
          </>
        ) : (
          <Piece
            gatewayUrl={gatewayUrl}
            threadId={threadId}
            block={block}
            agent={agent}
            account={account}
            working={working}
            actions={actions}
          />
        ),
    }),
  );
  if (speech?.text.trim())
    items.push({
      key: speech.key,
      kind: 'text',
      shown: <Spoken text={speech.text.trimStart()} writing onWriting={onWriting} />,
    });
  // An answer on its way is in its card; one that could not go is here, to be sent again.
  for (const item of outgoing) {
    if (arrived.has(item.clientKey) || (!item.error && isAnswerKey(item.clientKey))) continue;
    items.push({
      key: item.clientKey,
      kind: 'person',
      shown: (
        <Unsent
          gatewayUrl={gatewayUrl}
          threadId={threadId}
          item={item}
          onRetry={() => actions.onRetry(item)}
        />
      ),
    });
  }

  return (
    <div role="log" aria-label="Conversation" className="grid grid-cols-1">
      {items.map(({ key, kind, shown }, at) => (
        <div key={key} className={`grid min-w-0 grid-cols-1 ${room(items[at - 1]?.kind, kind)}`}>
          {shown}
        </div>
      ))}
    </div>
  );
}
