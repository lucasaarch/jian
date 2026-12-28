import { expect, it } from 'vitest';
import type { Channel, Session } from '../lib/api';
import { profile } from '../test/fixtures';
import { chatSections } from './chat-sections';

const chat = (id: string, channel: string, at: string, projectId?: string) =>
  ({
    id,
    profileId: profile.id,
    title: id,
    channel,
    createdAt: at,
    ...(projectId ? { projectId } : {}),
  }) as Session;

const ids = (sessions: Session[]) => sessions.map((session) => session.id);
const names = (sections: ReturnType<typeof chatSections>) =>
  sections.map((section) => [section.name, ids(section.sessions)]);

it('keeps all chats of the current agent together regardless of former projects', () => {
  const sections = chatSections({
    channels: [],
    sessions: [
      chat('a', 'gateway', '2026-10-21T00:00:00Z', 'p1'),
      { ...chat('b', 'gateway', '2026-10-22T00:00:00Z'), folders: ['/work/app'] },
      chat('c', 'gateway', '2026-10-23T00:00:00Z'),
    ],
  });
  expect(names(sections)).toEqual([['Recent', ['c', 'b', 'a']]]);
});

it('shows a channel only when it is connected or has conversations', () => {
  const sections = chatSections({
    channels: [
      { id: 'c1', type: 'telegram' } as Channel,
      { id: 'c2', type: 'whatsapp', revokedAt: '2026-10-01T00:00:00Z' } as Channel,
    ],
    sessions: [
      chat('earlier', 'whatsapp', '2026-10-20T00:00:00Z'),
      chat('linked', 'whatsapp', '2026-10-21T00:00:00Z'),
      chat('script', 'api', '2026-10-19T00:00:00Z'),
    ],
  });

  expect(names(sections)).toEqual([
    ['Recent', []],
    ['WhatsApp', ['linked', 'earlier']],
    ['Telegram', []],
    ['API Server', ['script']],
  ]);
});

it('groups a channel conversation separately from app chats', () => {
  const sections = chatSections({
    channels: [],
    sessions: [{ ...chat('group', 'whatsapp', '2026-10-21T00:00:00Z'), scope: 'group' }],
  });

  expect(names(sections)).toEqual([
    ['Recent', []],
    ['WhatsApp', ['group']],
  ]);
});

it('keeps a chat whose project was removed among the conversations', () => {
  const sections = chatSections({
    channels: [],
    sessions: [chat('orphan', 'gateway', '2026-10-20T00:00:00Z', 'gone')],
  });

  expect(names(sections)).toEqual([['Recent', ['orphan']]]);
});

it('shows pinned chats once at the top and restores their date order when unpinned', () => {
  const old = { ...chat('old', 'gateway', '2026-10-01T00:00:00Z', 'p1'), pinned: true };
  const recent = chat('recent', 'gateway', '2026-10-30T00:00:00Z', 'p1');
  const input = { sessions: [old, recent], channels: [] };
  expect(names(chatSections(input))).toEqual([
    ['Pinned', ['old']],
    ['Recent', ['recent']],
  ]);
  expect(names(chatSections({ ...input, sessions: [{ ...old, pinned: false }, recent] }))).toEqual([
    ['Recent', ['recent', 'old']],
  ]);
});
