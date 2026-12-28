import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Message } from '../../lib/api';
import { AnswerMarkdown } from './conversation/answer-markdown';
import { ChatMessage, PersonLine } from './message';
import { bubbleActions } from './message-actions';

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
it('attaches controls and agent reactions to a user bubble without a header', async () => {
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
  expect(
    element.querySelector('.person-bubble + .message-tools button[aria-label="Copy message"]'),
  ).not.toBeNull();
  expect(
    element
      .querySelector('.person-bubble > .message-reactions [role="img"]')
      ?.getAttribute('aria-label'),
  ).toBe('Nova reacted 🎉');
});

it('shows the agent reaction without a read receipt', async () => {
  await act(async () =>
    root.render(
      <PersonLine
        message={{
          ...message,
          role: 'user',
          readAt: '2026-01-01T10:00:00Z',
          reactions: [{ actor: 'agent', emoji: '👍' }],
        }}
        agent={{ name: 'Nova', avatar: null }}
        people={new Map()}
        group={false}
        opensRun
      />,
    ),
  );
  expect(
    element.querySelector('.person-bubble > .message-reactions .reaction-badge'),
  ).not.toBeNull();
  expect(element.textContent).not.toContain('Read');
});

it('copies and quotes the chosen bubble with its original message id across a joined reply', async () => {
  const next = { ...message, id: 'next', content: 'Keep this.\n\nOnly **this** paragraph.' };
  const reply = vi.fn();
  const writeText = vi.fn(async () => {});
  const text = `${message.content}\n\n${next.content}`;
  await act(async () =>
    root.render(
      <AnswerMarkdown
        text={text}
        actions={bubbleActions({ ...message, content: text }, reply, [message, next])}
      />,
    ),
  );
  const rows = element.querySelectorAll('.bubble-row');
  expect(rows).toHaveLength(3);
  const action = (label: string) =>
    rows[2].querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  try {
    await act(async () => action('Copy message')?.click());
    expect(writeText).toHaveBeenCalledWith('Only **this** paragraph.');
    await act(async () => action('Reply to message')?.click());
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'next', content: 'Only **this** paragraph.' }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps fenced code, lists and headings intact and caps long sequences without dropping text', async () => {
  const text =
    '## Tasks\n\n- One\n- Two\n\n~~~js\none();\n\ntwo();\n~~~\n\n' +
    Array.from({ length: 10 }, (_, i) => `Note ${i}`).join('\n\n');
  await act(async () => root.render(<AnswerMarkdown text={text} />));
  const rows = element.querySelectorAll('.bubble-row');
  expect(rows).toHaveLength(8);
  expect(rows[0].querySelectorAll('li')).toHaveLength(2);
  expect(rows[0].querySelector('h4')?.textContent).toBe('Tasks');
  expect(rows[1].querySelector('pre')?.textContent).toBe('one();\n\ntwo();');
  expect(rows[7].textContent).toContain('Note 9');
});
