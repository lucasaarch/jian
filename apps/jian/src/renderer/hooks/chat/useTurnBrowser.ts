import { useIsPresent } from 'motion/react';
import { useLayoutEffect, useRef } from 'react';
import {
  type BrowserRequest,
  type BrowserScope,
  browserScopeKey,
  type InspectorReply,
} from '../../../shared/browser';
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

  return (scope: BrowserScope, signal: AbortSignal) => {
    const bridge = window.jian?.browser;
    const visible = view.current;
    if (!bridge || !visible || visible.composerFocus !== composerFocus) return;
    const access = AbortSignal.any([visible.signal, signal]);
    const handled = new Set<string>();
    const key = browserScopeKey(scope);
    return async (event: BrowserRequest, conversationId: string | undefined) => {
      const { requestId, command } = event;
      if (
        !conversationId ||
        event.conversationId !== conversationId ||
        (scope.conversationId && scope.conversationId !== conversationId) ||
        handled.has(requestId)
      )
        return;
      handled.add(requestId);
      const selection = useWorkspaceStore.getState().selection;
      let reply: InspectorReply;
      // The Inspector keeps its draft key until the first reply completes.
      if (access.aborted || !selection || browserScopeKey(selection) !== key) {
        reply = { error: 'Open this conversation in Jian Desktop to use its browser.' };
      } else {
        reveal.current();
        const stop = () => bridge.cancelControl(requestId);
        access.addEventListener('abort', stop, { once: true });
        try {
          reply = await bridge.control(key, requestId, command);
        } catch {
          reply = {
            error: 'The browser action could not be confirmed. Check the page before retrying.',
          };
        } finally {
          access.removeEventListener('abort', stop);
        }
      }
      signal.throwIfAborted();
      await llmApi.answerBrowser(
        scope.gatewayId,
        { id: scope.agentId, conversationId },
        { requestId, reply },
        signal,
      );
    };
  };
}
