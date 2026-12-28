'use client';

import { createContext, memo, type ReactNode, useContext, useState } from 'react';
import type { GatewayApi, Message, Person, Profile } from '../../../lib/api';
import { CrewBubbles } from '../crew';
import { ApprovalCard, QuestionBubble } from '../decision-cards';
import { MessageMedia } from '../media';
import { authored, cleanText, mine, PersonLine } from '../message';
import { bubbleActions, MessageReactions } from '../message-actions';
import { OutgoingFiles, OutgoingState, sentMessage } from '../outgoing';
import { AgentLine } from './agent-line';
import { AnswerMarkdown } from './answer-markdown';
import { LiveWork } from './live-answer';
import { type Row, sameRow } from './rows';
import { useConversation } from './store';
import { answers } from './turns';

/** What every row draws with that is not the row itself: the same for the whole conversation. */
export type RowEnv = {
  opened: boolean;
  profileId: string;
  media?: GatewayApi['media'];
  agent?: Pick<Profile, 'name' | 'avatar'>;
  agents: Pick<Profile, 'id' | 'name' | 'avatar'>[];
  group: boolean;
  chat?: string;
  onReply?: (message: Message) => void;
  decide: (runId: string, decision: 'approve' | 'reject') => void;
  answer: (runId: string, choice: string) => void;
};

export const RowContext = createContext<RowEnv | null>(null);
/** An answer or a decision is on its way: every card waits. Read by the cards alone. */
export const DecidingContext = createContext(false);

/** Who wrote a line, to tell where a run of lines from one writer begins. */
const who = (message: Message) =>
  answers(message) ? 'agent' : (authored(message).id ?? authored(message).name ?? '');

type Asking = Extract<Row, { kind: 'approval' | 'question' }>;

function Asked({ row, env }: { row: Asking; env: RowEnv }) {
  const busy = useContext(DecidingContext);
  return row.kind === 'approval' ? (
    <ApprovalCard
      approval={row.approval}
      chat={env.chat}
      busy={busy}
      onDecide={(decision) => env.decide(row.runId, decision)}
    />
  ) : (
    <QuestionBubble
      question={row.question}
      busy={busy}
      onAnswer={(choice) => env.answer(row.runId, choice)}
    />
  );
}

function draw(row: Row, env: RowEnv, people: Map<string, Person>): ReactNode {
  switch (row.kind) {
    case 'message':
      return drawMessage(row, env, people);
    case 'approval':
    case 'question':
      return (
        <div className="chat-line theirs" key="line">
          <CrewBubbles agents={row.crewBefore} />
          <Asked row={row} env={env} />
        </div>
      );
    case 'crew':
      return (
        <div className="chat-line theirs" key="line">
          <CrewBubbles agents={row.agents} />
        </div>
      );
    case 'outgoing': {
      const message = sentMessage(row.item, env.profileId);
      return (
        <PersonLine
          key="line"
          message={message}
          group={env.group}
          people={people}
          opensRun={false}
          agent={env.agent}
          outgoing={row.item.state}
        >
          {env.media && row.item.mediaIds.length > 0 ? (
            <MessageMedia
              api={{ media: env.media }}
              profileId={env.profileId}
              content={message.content}
            />
          ) : null}
          {row.item.files?.length ? <OutgoingFiles files={row.item.files} /> : null}
          <OutgoingState item={row.item} />
        </PersonLine>
      );
    }
    case 'live':
      return (
        <div className="chat-line theirs">
          <CrewBubbles agents={row.crew} live={env.opened} />
        </div>
      );
  }
}

function drawMessage(
  row: Extract<Row, { kind: 'message' }>,
  env: RowEnv,
  people: Map<string, Person>,
): ReactNode {
  const { message, previous } = row;
  const media = env.media ? (
    <MessageMedia
      api={{ media: env.media }}
      profileId={env.profileId}
      content={message.content}
      drawn={row.drawn}
      voiceReply={!mine(message)}
    />
  ) : null;
  const agent =
    message.call && message.role === 'user'
      ? env.agents.find((item) => item.id === message.call?.profileId)
      : env.agent;

  if (mine(message)) {
    return (
      <PersonLine
        key="line"
        message={message}
        group={env.group}
        people={people}
        opensRun={!previous || who(previous) !== who(message)}
        agent={agent}
        onReply={env.onReply}
      >
        {media}
      </PersonLine>
    );
  }
  const { onReply } = env;
  const text = cleanText(message.content);
  const actions = bubbleActions(message, onReply, row.sources);

  return (
    <AgentLine
      key="line"
      agent={agent}
      messageId={message.id}
      actions={!text && actions?.('', 0)}
      before={<CrewBubbles agents={row.crewBefore} />}
      text={
        text && (
          <div className="chat-text answer-text">
            <AnswerMarkdown
              text={text}
              entry={!env.opened ? 'opening' : row.fresh ? 'new' : 'existing'}
              actions={actions}
            />
          </div>
        )
      }
      reactions={<MessageReactions message={message} agentName={agent?.name} />}
    >
      {media}
    </AgentLine>
  );
}

function HistoryRow({ row }: { row: Row }) {
  const env = useContext(RowContext);
  if (!env) throw new Error('A history row needs a RowContext around it.');
  // Read once, as the row first draws: the next build marks it seen, which must not end the
  // animation it started.
  const [fresh] = useState(row.kind === 'outgoing' || ('fresh' in row && row.fresh));
  const people = useConversation((state) => state.people);
  if (row.kind === 'live' && !row.crew.length) return null;
  return (
    <div className="history-row" data-fresh={fresh || undefined}>
      {draw(row, env, people)}
    </div>
  );
}

/** One row of the conversation, drawn again only when what it shows changed. */
export const RowView = memo(HistoryRow, (a, b) => sameRow(a.row, b.row));

/** Stays mounted below the messages as each completed paragraph arrives. */
export function CurrentActivity({ rows }: { rows: Row[] }) {
  const env = useContext(RowContext);
  const caller = useConversation((state) => state.callRun?.profileId);
  const live = rows.findLast((row) => row.kind === 'live');
  if (!live || !env) return null;
  const agent = live.side === 'call' ? env.agents.find((item) => item.id === caller) : env.agent;
  return (
    <div className="history-row">
      <div className="chat-line theirs current-activity">
        <LiveWork
          agent={agent}
          side={live.side}
          runId={live.runId}
          createdAt={live.createdAt}
          status={live.status}
          steps={live.steps}
        />
      </div>
    </div>
  );
}
