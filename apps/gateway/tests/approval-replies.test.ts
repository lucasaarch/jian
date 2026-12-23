import { randomUUID } from 'node:crypto';
import type { RunApproval } from '@jian/contracts';
import { describe, expect, it } from 'vitest';
import { buildRunQuestion } from '../src/agent/ask-user.js';
import { ApiChannel } from '../src/channels/api.js';
import { ChannelRegistry } from '../src/channels/registry.js';
import { readQuestionReply } from '../src/channels/replies.js';
import { Channels } from '../src/channels/service.js';
import { TelegramChannel } from '../src/channels/telegram.js';
import type { Judge } from '../src/decisions/service.js';
import { readRunAction } from '../src/runs/repository.js';
import { testServices } from './helpers/services.js';

type Sent = { path: string; body: Record<string, unknown> };

/** A Telegram chat whose contact asked one thing, and the run that took it, not started yet. */
async function chat(judge?: Judge) {
  const services = await testServices();
  const sent: Sent[] = [];
  const telegram: typeof fetch = async (url, options) => {
    const path = String(url).split('/').pop() ?? '';
    if (path === 'getMe') return Response.json({ ok: true, result: { id: 700, username: 'Bot' } });
    if (/^(getUserProfilePhotos|getChat|getFile)$/.test(path)) {
      return Response.json({ ok: true, result: { total_count: 0, photos: [] } });
    }
    sent.push({ path, body: JSON.parse(String(options?.body ?? '{}')) });
    return Response.json({ ok: true, result: { message_id: sent.length } });
  };
  const channels = new Channels(
    { ...services, ...(judge ? { decisions: { ask: services.decisions.ask, judge } } : {}) },
    telegram,
    new ChannelRegistry([new ApiChannel(), new TelegramChannel()]),
  );
  const profile = await services.profiles.createProfile({
    name: 'Atlas',
    instructions: 'Help.',
    model: { provider: 'openai', modelId: 'test', apiKeyEnv: 'JIAN_PROVIDER_TEST' },
  });
  const channel = await channels.connect(profile.id, {
    type: 'telegram',
    botToken: '123:synthetic-test-token',
  });
  let update = 100;
  const say = (text: string, actor = 42, room = false) =>
    channels.receive(channel.id, {
      type: 'telegram',
      headers: { 'x-telegram-bot-api-secret-token': channel.webhookToken },
      payload: {
        update_id: update++,
        message: {
          from: { id: actor, first_name: 'Ada' },
          chat: { id: room ? -22 : actor, type: room ? 'group' : 'private' },
          text,
        },
      },
    });

  await say('Send the report to the team');
  const [pending] = await channels.contacts(profile.id);
  if (!pending) throw new Error('Contact request missing');
  const contact = await channels.approveContact(profile.id, pending.id);
  const [run] = await services.runs.activities(profile.id);
  if (!run) throw new Error('Run missing');

  return { services, channels, profile, contact, run, sent, say };
}

/** The chat of {@link chat}, its run parked on an approval for what the contact asked. */
async function parked(judge?: Judge, owner = true) {
  const f = await chat(judge);
  const { services, channels, profile, run } = f;

  if (owner) await channels.updateContact(profile.id, f.contact.id, { isOwner: true });
  const approval: RunApproval = {
    id: randomUUID(),
    toolCallId: 'send-1',
    toolName: 'message_contact',
    kind: 'message',
    title: 'Send the report to the team',
    detail: 'One message to the team group with the report attached.',
    confirmLabel: 'Send it',
    request: '{"to":"team"}',
    askedAt: new Date().toISOString(),
  };
  await services.lifecycle.claim(run.id, profile.id, 'worker');
  await services.lifecycle.waitForApproval(profile.id, run.id, 'worker', approval, {
    toolName: 'message_contact',
    toolCallId: 'send-1',
    kind: 'message',
    input: { to: 'team' },
    state: 'pending',
  });
  await channels.dispatch();

  const approvalOf = async () => (await services.runs.run(profile.id, run.id)).approval;

  return { ...f, approvalOf };
}

/** The chat of {@link chat}, its run parked on a question the agent asked with `ask_user`. */
async function asking(isOwner: boolean) {
  const f = await chat();
  const { services, channels, profile, contact, run } = f;
  if (isOwner) await channels.updateContact(profile.id, contact.id, { isOwner: true });

  await services.lifecycle.claim(run.id, profile.id, 'worker');
  await services.lifecycle.wait(
    profile.id,
    run.id,
    'worker',
    buildRunQuestion(
      { prompt: 'Export the customer list for Ada?', choices: ['Approve', 'Do not approve'] },
      new Date().toISOString(),
    ),
  );
  await channels.dispatch();

  const said = () =>
    f.sent
      .filter((item) => item.path === 'sendMessage')
      .map((item) => String(item.body.text))
      .join('\n');
  const resumed = async () =>
    (await services.runs.activities(profile.id)).find((item) => item.continuationOf === run.id);

  return { ...f, said, resumed };
}

describe('Owner identity', () => {
  it('excludes rooms and transfers ownership without restoring it after a block or disconnect', async () => {
    const { profile, channels, contact, say } = await chat();
    const id = profile.id;
    const own = (key: string) => channels.updateContact(id, key, { isOwner: true });
    await own(contact.id);
    await say('Hello', 43, true);
    await say('Hello', 44);
    const people = await channels.contacts(id);
    const room = people.find((c) => c.scope === 'group');
    const other = people.find((c) => c.actorId === '44');
    if (!room || !other) throw new Error('Missing contacts');
    await channels.approveContact(id, room.id);
    await expect(own(room.id)).rejects.toMatchObject({ statusCode: 400 });
    await expect(own(other.id)).rejects.toMatchObject({ statusCode: 400 });
    const owners = async () =>
      (await channels.contacts(id)).filter((c) => c.isOwner).map((c) => c.id);
    expect(await owners()).toEqual([contact.id]);
    await channels.approveContact(id, other.id);
    await own(other.id);
    expect(await owners()).toEqual([other.id]);
    await channels.blockContact(id, other.id);
    await expect(own(other.id)).rejects.toMatchObject({ statusCode: 400 });
    await channels.approveContact(id, other.id);
    expect(await owners()).toEqual([]);
    await own(contact.id);
    await channels.revoke(id, contact.channelId);
    expect(await owners()).toEqual([]);
  });
  it('rechecks ownership after interpreting a reply outside the transaction', async () => {
    let revoke: () => Promise<unknown>;
    const f = await parked(async () => {
      await revoke();
      return {
        decision: {
          type: 'choice',
          choice: 'approve',
          probabilities: { approve: 1 },
          confidence: 1,
        },
      };
    });
    revoke = () => f.channels.updateContact(f.profile.id, f.contact.id, { isOwner: false });
    await f.say('Please send it now');
    expect((await f.approvalOf())?.decision).toBeUndefined();
    expect((await readRunAction(f.services.store.db, f.run.id))?.state).toBe('pending');
  });
});

describe('an approval asked in a Telegram chat', () => {
  it('asks for approval, with a button that says what it does', async () => {
    const f = await parked();

    // A chat gets each paragraph as its own bubble; the keyboard rides on the last one.
    const bubbles = f.sent.filter((item) => item.path === 'sendMessage');
    const ask = bubbles.at(-1);
    const said = bubbles.map((item) => item.body.text).join('\n');
    expect(said).toContain('Send the report to the team');
    expect(said).toContain('One message to the team group with the report attached.');
    expect(ask?.body.text).toBe('Reply yes to Send it, or no to stop.');
    expect(said.split('Send the report to the team')).toHaveLength(2);
    expect(ask?.body.reply_markup).toMatchObject({
      keyboard: [[{ text: 'Send it' }], [{ text: 'no' }]],
    });
  });

  it('withholds the request and ignores replies until the direct contact is Owner', async () => {
    const f = await parked(undefined, false);
    expect(JSON.stringify(f.sent)).not.toContain('Send the report to the team');

    await f.say('yes');
    expect((await f.approvalOf())?.decision).toBeUndefined();
    expect((await readRunAction(f.services.store.db, f.run.id))?.state).toBe('pending');

    await f.channels.updateContact(f.profile.id, f.contact.id, { isOwner: true });
    // The button's own label is a yes as well.
    await f.say('Send it');

    expect(await f.approvalOf()).toMatchObject({ decision: 'approved', decidedBy: 'contact' });
    const continuation = (await f.services.runs.activities(f.profile.id)).find(
      (item) => item.continuationOf === f.run.id,
    );
    expect(continuation).toBeDefined();
    expect(await readRunAction(f.services.store.db, continuation?.id as string)).toMatchObject({
      toolName: 'message_contact',
      state: 'approved',
    });
  });

  it('rejects an explicit no', async () => {
    const f = await parked();
    await f.say('No!');
    expect(await f.approvalOf()).toMatchObject({ decision: 'rejected' });
  });

  it('reads a yes in other words through Jev', async () => {
    const asked: unknown[] = [];
    const f = await parked(async (state, _questions, options) => {
      asked.push({ state, use: options.use });
      return {
        decision: {
          type: 'choice',
          choice: 'approve',
          probabilities: { approve: 0.92, reject: 0.03, other: 0.05 },
          confidence: 0.9,
        },
      };
    });

    await f.say('go ahead, they are waiting for it');

    expect(asked).toEqual([
      expect.objectContaining({
        use: 'replies',
        state: expect.objectContaining({ reply: 'go ahead, they are waiting for it' }),
      }),
    ]);
    expect(await f.approvalOf()).toMatchObject({ decision: 'approved', decidedBy: 'contact' });
  });

  it('takes a reply that decides nothing as a no, and keeps what was said', async () => {
    const f = await parked(async () => ({
      decision: {
        type: 'choice',
        choice: 'other',
        probabilities: { approve: 0.1, reject: 0.1, other: 0.8 },
        confidence: 0.8,
      },
    }));

    await f.say('Use the March numbers instead');

    expect(await f.approvalOf()).toMatchObject({
      decision: 'rejected',
      decidedBy: 'contact',
      note: 'Use the March numbers instead',
    });
  });
});

describe('a question the agent asks in a Telegram chat', () => {
  it('is the owner’s: not sent to a contact who may not approve, nor answered by them', async () => {
    const f = await asking(false);

    expect(f.said()).not.toContain('Export the customer list');

    // The contact saying yes is not the owner saying yes.
    await f.say('Approve');
    await f.channels.dispatch();

    const still = await f.services.runs.run(f.profile.id, f.run.id);
    expect(still.status).toBe('waiting');
    expect(still.question?.answer).toBeUndefined();
    expect(await f.resumed()).toBeUndefined();
    // What they wrote is kept for the agent to read when it resumes.
    const kept = await f.services.sessions.messages(f.profile.id, f.run.sessionId);
    expect(kept.find((item) => item.content === 'Approve')?.runId).toBe(f.run.id);

    // The owner answers from the panel, and the agent is told it was the owner.
    await f.services.runs.answerRun(f.profile.id, f.run.id, { text: 'Approve' });
    expect((await f.services.runs.run(f.profile.id, f.run.id)).question).toMatchObject({
      answer: 'Approve',
      answeredBy: 'owner',
    });
    expect((await f.resumed())?.input).toContain('The owner answered');
  });

  it('is answered in the designated Owner chat', async () => {
    const f = await asking(true);

    expect(f.said()).toContain('Export the customer list');

    await f.say('2');

    expect((await f.services.runs.run(f.profile.id, f.run.id)).question).toMatchObject({
      answer: 'Do not approve',
      answeredBy: 'contact',
    });
    expect((await f.resumed())?.input).not.toContain('The owner answered');
  });
});

describe('a question answered in a chat', () => {
  const question = {
    id: randomUUID(),
    prompt: 'Which file?',
    choices: ['March', 'April'],
    askedAt: new Date().toISOString(),
  };

  it('takes a number for its option, the option itself, and anything else as written', async () => {
    expect(await readQuestionReply(undefined, question, '2')).toBe('April');
    expect(await readQuestionReply(undefined, question, 'march')).toBe('March');
    expect(await readQuestionReply(undefined, question, 'Neither, use May')).toBe(
      'Neither, use May',
    );
  });

  it('asks Jev which option a reply in other words means', async () => {
    const judge: Judge = async () => ({
      choice: {
        type: 'choice',
        choice: 'c1',
        probabilities: { c0: 0.05, c1: 0.9, other: 0.05 },
        confidence: 0.9,
      },
    });

    expect(await readQuestionReply(judge, question, 'the later one')).toBe('April');
  });
});
