import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import {
  endLiveSession,
  type LiveVoiceStart,
  liveVoiceEvents,
  sendLiveAudio,
} from '../../api/live-voice';
import { createLiveAudio } from '../../lib/live-voice/audio';
import { refreshConversation } from '../../queries/conversations';

type CallOrigin = {
  scope: string;
  gatewayId: string;
  agentId: string;
  conversationId: string | null;
  center: number;
};
type Call = {
  origin: CallOrigin;
  status: 'connecting' | 'live' | 'working' | 'ending';
  startedAt?: number;
  muted: boolean;
};

type ActiveCall = {
  origin: CallOrigin;
  controller: AbortController;
  capture: AbortController;
  pending: string[];
  id?: string;
  muted: boolean;
  ending: boolean;
  setMuted?: (muted: boolean) => void;
};

type ConversationView = {
  scope: string;
  open: (conversationId: string) => void;
};

export const LiveVoiceContext = createContext<ReturnType<typeof useLiveVoiceSession> | null>(null);

export function useLiveVoice() {
  const voice = useContext(LiveVoiceContext);
  if (!voice) throw new Error('Live voice needs a window-level provider.');
  return voice;
}

export function useLiveVoiceSession() {
  const client = useQueryClient();
  const [call, setCall] = useState<Call>();
  const [failure, setFailure] = useState<{ scope: string; message: string }>();
  const active = useRef<ActiveCall | undefined>(undefined);
  const level = useRef(0);
  const conversationView = useRef<ConversationView | null>(null);
  const endButtonRef = useRef<HTMLButtonElement>(null);
  const getLevel = useCallback(() => level.current, []);
  const registerView = useCallback((view: ConversationView) => {
    conversationView.current = view;
    return () => {
      if (conversationView.current === view) conversationView.current = null;
    };
  }, []);

  useLayoutEffect(() => () => active.current?.controller.abort(), []);

  function close(session: ActiveCall) {
    if (active.current !== session) return;
    active.current = undefined;
    session.controller.abort();
    setCall(undefined);
    level.current = 0;
  }

  async function stop() {
    const session = active.current;
    if (!session || session.ending) return;
    if (!session.id) {
      close(session);
      return;
    }
    session.ending = true;
    session.capture.abort();
    level.current = 0;
    setCall((current) => current && { ...current, status: 'ending' });
    const { gatewayId, agentId, scope, conversationId: originalThread } = session.origin;
    try {
      const conversationId = await endLiveSession(gatewayId, session.id);
      if (!session.controller.signal.aborted && conversationId) {
        void refreshConversation(client, gatewayId, agentId, conversationId);
        const view = conversationView.current;
        if (conversationId !== originalThread && view?.scope === scope) view.open(conversationId);
      }
    } catch (cause) {
      if (!session.controller.signal.aborted)
        setFailure({
          scope,
          message: cause instanceof Error ? cause.message : 'Could not save the live call.',
        });
    } finally {
      if (!session.controller.signal.aborted) close(session);
    }
  }

  function toggleMute() {
    const session = active.current;
    if (!session?.id || session.ending) return;
    session.muted = !session.muted;
    session.setMuted?.(session.muted);
    session.pending.length = 0;
    level.current = 0;
    setCall((current) => current && { ...current, muted: session.muted });
  }

  async function start(
    origin: CallOrigin,
    options: Omit<LiveVoiceStart, 'agentId' | 'conversationId'>,
  ) {
    if (active.current) return;
    const session: ActiveCall = {
      origin,
      controller: new AbortController(),
      capture: new AbortController(),
      pending: [],
      muted: false,
      ending: false,
    };
    active.current = session;
    const { gatewayId, agentId, scope, conversationId } = origin;
    const { signal } = session.controller;
    const audioSignal = AbortSignal.any([signal, session.capture.signal]);
    setFailure(undefined);
    setCall({
      origin,
      status: 'connecting',
      muted: false,
    });
    const fail = (cause: unknown) => {
      if (active.current !== session || signal.aborted || session.ending) return;
      setFailure({
        scope,
        message: cause instanceof Error ? cause.message : 'The live voice session ended.',
      });
      close(session);
    };

    try {
      const audio = createLiveAudio(audioSignal);
      session.setMuted = audio.setMuted;
      const { pending } = session;
      let uploading = false;

      async function upload() {
        if (uploading || !session.id || audioSignal.aborted || session.muted) return;
        uploading = true;
        try {
          while (pending.length && !audioSignal.aborted && !session.muted)
            await sendLiveAudio(gatewayId, session.id, pending.splice(0, 4), audioSignal);
        } catch (cause) {
          fail(cause);
        } finally {
          uploading = false;
        }
      }

      await audio.microphone(
        (data, volume) => {
          if (session.muted) return;
          level.current = volume;
          if (!session.id) return;
          if (pending.length >= 15) {
            fail(new Error('The microphone connection is too slow.'));
            return;
          }
          pending.push(data);
          void upload();
        },
        () => fail(new Error('The microphone was disconnected.')),
      );
      for await (const event of liveVoiceEvents(
        gatewayId,
        { ...options, agentId, conversationId: conversationId ?? undefined },
        signal,
      )) {
        if (signal.aborted) return;
        if (session.ending) continue;
        if (event.type === 'ready') {
          session.id = event.sessionId;
          setCall({
            origin,
            status: 'live',
            startedAt: performance.now(),
            muted: false,
          });
        } else if (event.type === 'audio') audio.play(event.data);
        else if (event.type === 'interrupt') audio.interrupt();
        else if (event.type === 'working') {
          const status = event.active ? 'working' : 'live';
          setCall((current) => current && { ...current, status });
        } else if (event.type === 'error') throw new Error(event.message);
      }
      if (!signal.aborted) throw new Error('The live voice session ended.');
    } catch (cause) {
      fail(cause);
    }
  }

  return {
    start,
    stop,
    toggleMute,
    call,
    failure,
    getLevel,
    endButtonRef,
    registerView,
  };
}
