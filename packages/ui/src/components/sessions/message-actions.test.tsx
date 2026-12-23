import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Message } from '../../lib/api';
import { ChatMessage, PersonLine } from './message';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
});
const message: Message = {
  id: 'message',
  profileId: 'profile',
  sessionId: 'session',
  role: 'assistant',
  content: 'The proposal is ready.',
  createdAt: '2026-10-31T10:00:00Z',
};
it('anchors agent reactions to the user bubble without adding user header actions', async () => {
  await act(async () =>
    root.render(
      <ChatMessage
        message={{ ...message, role: 'user', reactions: [{ actor: 'agent', emoji: '🎉' }] }}
        agent={{ name: 'Nova', avatar: null }}
        people={new Map()}
        group={false}
        opensRun
      />,
    ),
  );
  expect(element.querySelector('.chat-speaker')).toBeNull();
  expect(element.querySelector('.message-tools')).toBeNull();
  expect(
    element
      .querySelector('.chat-line.mine > .message-reactions [role="img"]')
      ?.getAttribute('aria-label'),
  ).toBe('Nova reacted 🎉');
});

it('keeps the receipt below the bubble and the agent reaction in its own badge', async () => {
  await act(async () =>
    root.render(
      <PersonLine
        message={{ ...message, role: 'user', reactions: [{ actor: 'agent', emoji: '👍' }] }}
        agent={{ name: 'Nova', avatar: null }}
        people={new Map()}
        group={false}
        opensRun
        receipt="read"
      />,
    ),
  );
  const foot = element.querySelector('.chat-line.mine > .message-foot');
  expect(foot?.previousElementSibling?.className).toBe('message-reactions');
  expect(foot?.querySelector('.reaction-badge')).toBeNull();
  expect(foot?.querySelector('.message-receipt')?.textContent).toBe('Read');
  expect(element.querySelector('.chat-text .message-receipt')).toBeNull();
});
