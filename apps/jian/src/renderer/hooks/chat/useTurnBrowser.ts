import { useIsPresent } from 'motion/react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  type BrowserRequest,
  type BrowserScope,
  browserScopeKey,
  type InspectorReply,
} from '../../../shared/browser';
import { channelsApi } from '../../api/channels';
import { llmApi } from '../../api/llm';
import { useShell } from '../../components/shell/shellContext';
import { useWorkspaceStore } from '../../stores/workspaceStore';

export function useTurnBrowser(composerFocus: number) {
  const { inspector } = useShell();
  const present = useIsPresent();
  const reveal = useRef(inspector.showDefault);
  useLayoutEffect(() => {
    reveal.current = inspector.showDefault;
  }, [inspector.showDefault]);

  // A turn can keep streaming in the background. Its browser access ends when
  // this chat leaves the screen, including a switch between two unsaved drafts.
  const view = useRef<{ signal: AbortSignal; composerFocus: number } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!present) return;
    const controller = new AbortController();
    view.current = { signal: controller.signal, composerFocus };
    return () => {
      controller.abort();
      view.current = undefined;
    };
  }, [present, composerFocus]);

  return useCallback(
    (scope: BrowserScope, signal: AbortSignal, channel = false) => {
      const bridge = window.jian?.browser;
      const visible = view.current;
      if (!bridge || !visible || visible.composerFocus !== composerFocus) return;
      const access = AbortSignal.any([visible.signal, signal]);
      const handled = new Set<string>();
      const key = browserScopeKey(scope);
      return async (event: BrowserRequest, conversationId: string | undefined, replay = false) => {
        const { requestId, command } = event;
        if (
          !conversationId ||
          event.conversationId !== conversationId ||
          (scope.conversationId && scope.conversationId !== conversationId) ||
          handled.has(requestId)
        )
          return;
        const selection = useWorkspaceStore.getState().selection;
        let reply: InspectorReply;
        // The Inspector keeps its draft key until the first reply completes.
        if (access.aborted || !selection || browserScopeKey(selection) !== key) {
          if (!channel) return;
          reply = { error: 'Open this conversation in Jian Desktop to use its browser.' };
        } else {
          if (
            !channel &&
            !(await llmApi.claimBrowser(
              scope.gatewayId,
              { id: scope.agentId, conversationId },
              requestId,
              access,
              replay,
            ))
          ) {
            return;
          }
          handled.add(requestId);
          access.throwIfAborted();
          reveal.current();
          const stop = () => bridge.cancelControl(requestId);
          access.addEventListener('abort', stop, { once: true });
          try {
            reply = await bridge.control(key, requestId, command);
          } catch (error) {
            const reason = error instanceof Error ? ` (${error.name})` : '';
            reply = {
              error: `The Desktop browser bridge failed${reason}. Check the page before retrying.`,
            };
          } finally {
            access.removeEventListener('abort', stop);
          }
        }
        handled.add(requestId);
        signal.throwIfAborted();
        if (channel)
          return channelsApi.answerBrowser(
            scope.gatewayId,
            scope.agentId,
            conversationId,
            { requestId, reply },
            signal,
          );
        await llmApi.answerBrowser(
          scope.gatewayId,
          { id: scope.agentId, conversationId },
          { requestId, reply },
          signal,
        );
      };
    },
    [composerFocus],
  );
}

export function useChannelBrowser(
  gatewayId: string,
  agentId: string,
  conversationId: string,
  focus: number,
  active: boolean,
) {
  const present = useIsPresent();
  const begin = useTurnBrowser(focus);
  useEffect(() => {
    if (!active || !present) return;
    const controller = new AbortController();
    const { signal } = controller;
    const answer = begin({ gatewayId, agentId, conversationId }, signal, true);
    if (!answer) return;
    let busy = false;
    const poll = async () => {
      if (busy || signal.aborted || document.hidden) return;
      busy = true;
      try {
        const { request } = await channelsApi.claimBrowser(
          gatewayId,
          agentId,
          conversationId,
          signal,
        );
        if (request && !signal.aborted) await answer(request, conversationId);
      } catch {
        // A lost reply must not cause the same command to run again.
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = setInterval(poll, 700);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [gatewayId, agentId, conversationId, active, begin, present]);
}
