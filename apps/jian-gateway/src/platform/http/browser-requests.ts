import { randomUUID } from 'node:crypto';
import type {
  BrowserCommand,
  BrowserReply,
  DesktopBrowser,
} from '#gateway/core/runtime/browser-tools.js';

export type BrowserRequest = {
  type: 'browser-request';
  requestId: string;
  conversationId: string;
  command: BrowserCommand;
};

// Only the initiating stream gets the one-use request ID. Persisted tool calls are
// history and must never cause a second click when a client resumes a turn.
export class BrowserRequests {
  private pending = new Map<
    string,
    {
      tenantId: string;
      agentId: string;
      conversationId: string;
      finish: (reply: BrowserReply) => void;
    }
  >();

  forStream(
    tenantId: string,
    agentId: string,
    signal: AbortSignal,
    send: (request: BrowserRequest) => Promise<void>,
  ): DesktopBrowser {
    return async (conversationId, command) => {
      signal.throwIfAborted();
      const requestId = randomUUID();
      let resolve!: (reply: BrowserReply) => void;
      const promise = new Promise<BrowserReply>((done) => {
        resolve = done;
      });
      const finish = (reply: BrowserReply) => {
        if (this.pending.delete(requestId)) resolve(reply);
      };
      const stop = () =>
        finish({
          error: 'The browser did not confirm the outcome. Inspect the page before retrying.',
        });
      this.pending.set(requestId, { tenantId, agentId, conversationId, finish });
      const timer = setTimeout(stop, 25_000);
      signal.addEventListener('abort', stop, { once: true });
      try {
        await send({ type: 'browser-request', requestId, conversationId, command });
        const reply = await promise;
        signal.throwIfAborted();
        return reply;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        this.pending.delete(requestId);
      }
    };
  }

  answer(
    tenantId: string,
    agentId: string,
    conversationId: string,
    requestId: string,
    reply: BrowserReply,
  ) {
    const pending = this.pending.get(requestId);
    if (
      !pending ||
      pending.tenantId !== tenantId ||
      pending.agentId !== agentId ||
      pending.conversationId !== conversationId
    )
      return false;
    pending.finish(reply);
    return true;
  }
}
