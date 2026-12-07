import type {
  ClientMessage,
  ClientRequest,
  ClientResponse,
  DeltaPayload,
  Resume,
  ServerMessage,
} from '@jian/protocol';
import { sentence } from '../lib/format';
import { gatewayCredential } from './gatewayApi';

/** The version of the socket's protocol this panel speaks. */
const PROTOCOL_VERSION = 1;
/** What is followed: conversations, what is made in them, and the machines. */
const TOPICS = ['threads', 'artifacts', 'machines'] as const;
/** The gateway will not have this client, however often it comes back. */
const REFUSALS = [4001, 4003];
const FIRST_RETRY_MS = 500;
const LAST_RETRY_MS = 10_000;
const ANSWER_MS = 10_000;

export type Connection = 'connecting' | 'live' | 'lost';

interface Listener {
  onDelta: (payload: DeltaPayload) => void;
  /** Something may have been missed: what was read before has to be read again. */
  onResync: () => void;
  onConnection: (connection: Connection) => void;
}

function socketUrl(gatewayUrl: string): URL {
  const url = new URL('/v1/ws', gatewayUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url;
}

/** A browser cannot set `Authorization` on a socket, so the token travels as a subprotocol. */
function subprotocols(): string[] | undefined {
  const token = gatewayCredential();
  return token ? ['jian.v1', `jian.token.${token}`] : undefined;
}

/** Asks one thing of the gateway that only its socket answers, over a connection of its own. */
export function ask(gatewayUrl: string, request: ClientRequest): Promise<ClientResponse> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(socketUrl(gatewayUrl), subprotocols());
    const send = (message: ClientMessage) => socket.send(JSON.stringify(message));
    const timer = window.setTimeout(() => socket.close(), ANSWER_MS);
    socket.onopen = () => send({ type: 'hello', protocolVersion: PROTOCOL_VERSION });
    socket.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as ServerMessage;
      if (message.type === 'welcome') return send({ type: 'request', id: 'ask', request });
      if (message.type === 'reply') resolve(message.response);
      else if (message.type === 'error') reject(new Error(sentence(message.error.message)));
      else return;
      socket.close();
    };
    // Closed after an answer, this changes nothing.
    socket.onclose = () => {
      window.clearTimeout(timer);
      reject(new Error('The gateway did not answer. Try again.'));
    };
  });
}

/**
 * What happens in the threads, as it happens. It comes back by itself when the connection drops,
 * from where it was: the gateway replays what was missed, or says that it cannot. Returns what
 * ends it.
 */
export function followThreads(gatewayUrl: string, listener: Listener): () => void {
  const url = socketUrl(gatewayUrl);
  let socket: WebSocket | undefined;
  const resumes = new Map<string, Resume>();
  let retry = FIRST_RETRY_MS;
  let timer: number | undefined;
  let ended = false;

  const send = (message: ClientMessage) => socket?.send(JSON.stringify(message));

  const hear = (message: ServerMessage) => {
    switch (message.type) {
      case 'welcome':
        for (const topic of TOPICS)
          send({
            type: 'request',
            id: topic,
            request: { method: 'subscribe', topic, resume: resumes.get(topic) ?? null },
          });
        break;
      case 'reply':
        if (message.response.type !== 'subscribed') break;
        retry = FIRST_RETRY_MS;
        listener.onConnection('live');
        // The first time there is nothing to replay, and what was read came before.
        if (!resumes.has(String(message.id)) || message.response.resync) {
          const { epoch, seq } = message.response;
          resumes.set(String(message.id), { epoch, seq });
          listener.onResync();
        }
        break;
      case 'error':
        // Not let in to the topic now, for the rate or for good: as if it had dropped.
        socket?.close();
        break;
      case 'delta': {
        // A replay may repeat what came live, and pieces of text must not be heard twice.
        const resume = resumes.get(message.topic);
        if (!resume || message.seq <= resume.seq) break;
        resumes.set(message.topic, { ...resume, seq: message.seq });
        listener.onDelta(message.payload);
        break;
      }
      case 'resync':
        resumes.set(message.topic, { epoch: message.epoch, seq: message.seq });
        listener.onResync();
        break;
    }
  };

  const connect = () => {
    window.clearTimeout(timer);
    const opened = new WebSocket(url, subprotocols());
    socket = opened;
    opened.onopen = () => send({ type: 'hello', protocolVersion: PROTOCOL_VERSION });
    opened.onmessage = (event) => {
      if (socket === opened) hear(JSON.parse(String(event.data)) as ServerMessage);
    };
    opened.onclose = (event) => {
      if (ended || socket !== opened) return;
      listener.onConnection('lost');
      if (REFUSALS.includes(event.code)) return;
      timer = window.setTimeout(connect, retry);
      retry = Math.min(retry * 2, LAST_RETRY_MS);
    };
  };
  // Back from sleep or from no network, there is no reason to sit out the wait.
  const hurry = () => {
    if (socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING)
      return;
    retry = FIRST_RETRY_MS;
    connect();
  };

  listener.onConnection('connecting');
  // Let React's development Strict Mode finish its setup/cleanup probe before opening a socket.
  timer = window.setTimeout(connect, 0);
  window.addEventListener('online', hurry);
  return () => {
    ended = true;
    window.clearTimeout(timer);
    window.removeEventListener('online', hurry);
    socket?.close();
  };
}
