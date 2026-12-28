'use client';

import type { ReactNode } from 'react';
import { AgentFace } from '../../../kit';
import type { Profile } from '../../../lib/api';

/** The speaker of a message carried from another agent. */
export function ChatSpeaker({ agent }: { agent?: Pick<Profile, 'name' | 'avatar'> }) {
  return (
    <span className="chat-speaker" data-author="assistant">
      <AgentFace name={agent?.name ?? 'Agent'} avatar={agent?.avatar} size={1.25} />
      {agent?.name ?? 'Agent'}
    </span>
  );
}

/** Media, content, actions and reactions share one author. */
export function AgentLine({
  agent,
  messageId,
  pending = false,
  actions,
  before,
  text,
  children,
  reactions,
}: {
  agent?: Pick<Profile, 'name' | 'avatar'>;
  /** The stored message's id, for the conversation map; none while it is being written. */
  messageId?: string;
  /** Still being written: read out as it changes. */
  pending?: boolean;
  /** Fallback for a message with attachments and no text. */
  actions?: ReactNode;
  /** Above the text: the tools used to write it, or the work under way, and agents spawned. */
  before?: ReactNode;
  text?: ReactNode;
  children?: ReactNode;
  reactions?: ReactNode;
}) {
  return (
    <article
      className={`chat-line theirs${pending ? ' pending' : ''}`}
      data-message-id={messageId}
      aria-live={pending ? 'polite' : undefined}
    >
      <span className="sr-only">{agent?.name ?? 'Agent'}</span>
      {before}
      {text}
      {children}
      {reactions}
      {actions}
    </article>
  );
}
