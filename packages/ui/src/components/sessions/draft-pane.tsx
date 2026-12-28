'use client';

import { useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { AgentLabel, ToolbarGroups } from '../../kit';
import type { GatewayApi, MediaUpload, Message, Profile, Session } from '../../lib/api';
import { useAppearance } from '../../lib/appearance';
import { usePhone } from '../../lib/phone';
import { keys } from '../../lib/query/keys';
import { type Attachment, draftKey, useAttached, useDrafts } from '../../lib/stores/drafts';
import { releaseFiles, uploadOnce } from '../../lib/stores/outbox';
import { useSearchParams } from '../../platform/navigation';
import { AgentHero } from './agent-hero';
import { ChatComposer } from './chat-composer';
import { ContextRing } from './context-ring';
import { adoptInspector } from './inspector-host';
import { InspectorPageTools } from './inspector-opener';
import { ChatMessage } from './message';
import { OutgoingFiles } from './outgoing';
import { AgentActivity } from './thought-line';
import { ComposerNotice } from './trouble';
import { PlacePicker } from './workspace-picker';

const openingTitle = (text: string, hasMedia: boolean) => {
  const opening = text.trim().replace(/\s+/g, ' ');
  if (!opening) return hasMedia ? 'Shared files' : 'New chat';
  return opening.length <= 60 ? opening : `${opening.slice(0, 59).trimEnd()}…`;
};

/** A first message on its way: on screen at once, while the chat is made behind it. */
type Sending = {
  text: string;
  /** Uploaded behind the message, in the chat once it exists; their ids are known only then. */
  files: Attachment[];
  /** One press is one message, however many times it has to be tried. */
  requestKey: string;
  startedAt: string;
  failed?: string;
};

const NO_PEOPLE = new Map();

/**
 * A new chat, written before it exists: the conversation is created with its first upload or
 * message, never by opening the page, so an abandoned draft leaves nothing behind. Its model
 * choice is its own.
 */
export function DraftPane({
  api,
  profile,
  opened,
  sent,
  refresh,
}: {
  api: GatewayApi;
  profile: Profile;
  /** The draft became this conversation. */
  opened: (sessionId: string) => void;
  sent: () => void;
  refresh: () => void;
}) {
  const client = useQueryClient();
  const pane = useRef<HTMLElement>(null);
  const phone = usePhone();
  const arriving = useSearchParams().has('arriving');
  const { still } = useAppearance();
  useEffect(() => {
    if (!arriving) return;
    // Focus waits for the visible arrival, including on phones where it can open the keyboard.
    const timer = setTimeout(
      () => pane.current?.querySelector('textarea')?.focus({ preventScroll: true }),
      still ? 0 : 1100,
    );
    return () => clearTimeout(timer);
  }, [arriving, still]);
  const [model, setModel] = useState<Session['model']>();
  const [machineId, setMachineId] = useState<string>();
  const created = useRef<{ made: Promise<Session>; machineId: string | undefined } | null>(null);
  // An attachment may create the session before the final machine choice.
  const ensure = async () => {
    const ready = created.current;
    if (ready) {
      const session = await ready.made;
      if (ready.machineId !== machineId) {
        await api.setGatewaySessionTarget(profile.id, session.id, {
          projectId: null,
          remoteMachineId: machineId ?? null,
        });
        ready.machineId = machineId;
      }
      return session;
    }
    const made = api
      .createGatewaySession(profile.id, machineId ? { remoteMachineId: machineId } : {})
      .catch((failure) => {
        created.current = null;
        throw failure;
      });
    created.current = { made, machineId };
    return made;
  };
  const uploadFile = async (file: MediaUpload) => {
    const session = await ensure();
    return api.upload(profile.id, session.id, file);
  };
  const [sending, setSending] = useState<Sending>();
  const [composerRound, setComposerRound] = useState(0);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const words = draftKey(profile.id);

  /** Everything the chat needs, under a message already on screen. */
  const start = async (message: Sending) => {
    try {
      const session = await ensure();
      // Uploaded once however many tries it takes: a file that went up keeps its id.
      const mediaIds = await Promise.all(
        message.files.map((file) =>
          uploadOnce(file, uploadFile).catch((failure) => {
            const why = failure instanceof Error ? ` ${failure.message}` : '';
            throw new Error(`Could not upload ${file.name}.${why}`);
          }),
        ),
      );
      const title = openingTitle(message.text, message.files.length > 0);
      // The sidebar shows the chat as soon as it exists, under its opening for now; the rest
      // follows behind it. The opening is never saved as the name: a chat already named is one
      // the agent leaves alone, so saving it would keep the agent from titling the chat.
      client.setQueryData<Session[]>(keys.sessions(profile.id), (known = []) => [
        { ...session, title },
        ...known.filter((item) => item.id !== session.id),
      ]);
      await Promise.all([
        model ? api.setSessionModel(profile.id, session.id, model) : undefined,
        // Files alone give the agent no words to title the chat from.
        message.text.trim() ? undefined : api.renameSession(profile.id, session.id, title),
      ]);
      const run = await api.send(
        profile.id,
        session.id,
        message.text,
        mediaIds,
        message.requestKey,
      );
      created.current = null;
      releaseFiles(message.files);
      useDrafts.getState().write(words, '');
      // Left already: the message is delivered, and the owner's place is theirs.
      if (!here.current) return;
      // The conversation opens with what is on screen now, and reads the rest under it.
      const shown: Message = {
        id: message.requestKey,
        profileId: profile.id,
        sessionId: session.id,
        runId: run.id,
        role: 'user',
        content: message.text,
        createdAt: message.startedAt,
        reactions: [],
      } as Message;
      client.setQueryData(['history', profile.id, session.id], {
        messages: [shown],
        tools: [],
        asks: [],
        callTools: [],
        subagents: [],
        people: [],
        run,
      });
      adoptInspector(session.id);
      opened(session.id);
      sent();
    } catch (failure) {
      if (!here.current) return;
      setSending({
        ...message,
        failed: failure instanceof Error ? failure.message : 'The gateway did not answer.',
      });
    }
  };

  return (
    <section ref={pane} className="conversation-pane" aria-label="New chat">
      {!phone && (
        <ToolbarGroups
          ariaLabel="Page toolbar"
          center={<AgentLabel name={profile.name} avatar={profile.avatar} />}
          trailing={<InspectorPageTools />}
          className="page-content-toolbar"
        />
      )}
      {sending ? (
        <div className="message-history" aria-busy={!sending.failed}>
          <div className="message-list">
            <ChatMessage
              message={
                {
                  id: sending.requestKey,
                  profileId: profile.id,
                  sessionId: sending.requestKey,
                  role: 'user',
                  content: sending.text,
                  createdAt: sending.startedAt,
                  reactions: [],
                } as Message
              }
              group={false}
              people={NO_PEOPLE}
              opensRun
              agent={profile}
            >
              {sending.files.length > 0 && <OutgoingFiles files={sending.files} />}
            </ChatMessage>
            {!sending.failed && (
              <div className="chat-line theirs work">
                <AgentActivity agent={profile} label="Starting" />
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="draft-empty">
          <AgentHero
            variant="chat"
            name={profile.name}
            avatar={profile.avatar}
            {...(arriving ? { handoffId: profile.id } : {})}
          />
        </div>
      )}
      <motion.div
        initial={arriving && !still ? { opacity: 0, y: 32 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.75, delay: 0.3, ease: [0.23, 1, 0.32, 1] }}
      >
        <ChatComposer
          settings={{
            api,
            profileId: profile.id,
            draftModel: model,
            onDraftChange: setModel,
            saved: refresh,
          }}
          key={composerRound}
          draft
          focusOnMount={!arriving}
          locked={Boolean(sending)}
          draftKey={words}
          above={
            sending?.failed ? (
              <ComposerNotice
                title="This message was not sent"
                detail={`${sending.failed} It is safe here: try again, or close this to change it.`}
                action="Try again"
                onAction={() => {
                  const again = { ...sending, failed: undefined };
                  setSending(again);
                  void start(again);
                }}
                onClose={() => {
                  // Back in the field to be changed, as it was before it was sent.
                  useDrafts.getState().write(words, sending.text);
                  useAttached.getState().change(words, () => sending.files);
                  setSending(undefined);
                  setComposerRound((round) => round + 1);
                }}
              />
            ) : (
              !sending && <PlacePicker machineId={machineId} onChange={setMachineId} />
            )
          }
          modelControl={<ContextRing profileId={profile.id} />}
          name={profile.name}
          avatar={profile.avatar}
          upload={uploadFile}
          // Done as far as the owner can tell: the words are in the conversation already, and the
          // field empties. What is still to happen happens under them.
          send={async (text, files) => {
            const message: Sending = {
              text,
              files,
              requestKey: crypto.randomUUID(),
              startedAt: new Date().toISOString(),
            };
            setSending(message);
            void start(message);
            // The composer forgets its draft next. It stays written until the gateway has it, so
            // closing the app in that moment does not lose it.
            setTimeout(() => useDrafts.getState().write(words, text), 0);
          }}
          onSent={() => {}}
        />
      </motion.div>
    </section>
  );
}
