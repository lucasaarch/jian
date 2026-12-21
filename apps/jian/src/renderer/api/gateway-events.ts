import type { FollowGatewayEventsData, GatewayEvent } from '@jian/protocol';
import { gatewayBaseUrl, gatewayClient } from './client';
import { readSseFrames } from './sse';

export type GatewayResource = Extract<GatewayEvent, { type: 'change' }>['resource'];

function parseEvent(json: string): GatewayEvent {
  const event: unknown = JSON.parse(json);
  if (
    !event ||
    typeof event !== 'object' ||
    !('type' in event) ||
    !('cursor' in event) ||
    typeof event.cursor !== 'string' ||
    !/^(?:0|[1-9][0-9]{0,18})$/.test(event.cursor)
  ) {
    throw new Error('The gateway returned an invalid change event.');
  }

  if (event.type === 'ready' || event.type === 'reset') {
    return { type: event.type, cursor: event.cursor };
  }
  if (
    event.type === 'change' &&
    'resource' in event &&
    (event.resource === 'agents' ||
      event.resource === 'providers' ||
      event.resource === 'conversations' ||
      event.resource === 'artifacts' ||
      event.resource === 'usage' ||
      event.resource === 'memories' ||
      event.resource === 'defaults') &&
    'action' in event &&
    (event.action === 'created' || event.action === 'updated' || event.action === 'deleted')
  ) {
    return {
      type: event.type,
      cursor: event.cursor,
      resource: event.resource,
      action: event.action,
      id: 'id' in event && typeof event.id === 'string' ? event.id : undefined,
      agentId: 'agentId' in event && typeof event.agentId === 'string' ? event.agentId : undefined,
      conversationId:
        'conversationId' in event && typeof event.conversationId === 'string'
          ? event.conversationId
          : undefined,
      artifactId:
        'artifactId' in event && typeof event.artifactId === 'string'
          ? event.artifactId
          : undefined,
      ...('focusArtifact' in event && event.focusArtifact === true ? { focusArtifact: true } : {}),
      ...('notice' in event &&
      (event.notice === 'completed' || event.notice === 'waiting' || event.notice === 'failed')
        ? { notice: event.notice }
        : {}),
    };
  }
  throw new Error('The gateway returned an unsupported change event.');
}

export async function* streamGatewayEvents(
  gatewayId: string,
  cursor: string | undefined,
  signal: AbortSignal,
  onActivity: () => void,
): AsyncGenerator<GatewayEvent> {
  const headers = new Headers({ accept: 'text/event-stream' });
  if (cursor !== undefined) headers.set('last-event-id', cursor);
  const request = () =>
    gatewayClient.get({
      baseUrl: gatewayBaseUrl(gatewayId),
      url: '/v1/events' satisfies FollowGatewayEventsData['url'],
      parseAs: 'stream',
      query: {
        includeMemories: 'true',
        includeDefaults: 'true',
      } satisfies FollowGatewayEventsData['query'],
      headers,
      signal,
    });

  for await (const frame of readSseFrames(request, { maxBufferSize: 64 * 1024, onActivity })) {
    yield parseEvent(frame.data);
  }
}
