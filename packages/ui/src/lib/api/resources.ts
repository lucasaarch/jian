import type {
  GraphQuery,
  MapQuery,
  MemoryEdge,
  MemoryInput,
  MemoryMap,
  MemoryMerge,
  MemoryResolution,
  PanelUsage,
} from '@jian/contracts';
import { type Client, profile } from './params';
import { result } from './result';
import type { ScheduleInput, SchedulePatch } from './types';

/** What the agent carries between runs: what it remembers and what it knows how to do. */
export const resourceCalls = (client: Client) => ({
  /** Notifications on this device: the key to subscribe with, and the subscription itself. */
  pushKey: () => result(client.GET('/v1/push/key')),
  subscribePush: (body: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    result(client.PUT('/v1/push/subscriptions', { body })),
  unsubscribePush: (endpoint: string) =>
    result(client.POST('/v1/push/subscriptions/remove', { body: { endpoint } })),
  sshKeys: () => result(client.GET('/v1/ssh-keys')),
  createSshKey: (body: { name: string }) => result(client.POST('/v1/ssh-keys', { body })),
  deleteSshKey: (keyId: string) =>
    result(client.DELETE('/v1/ssh-keys/{keyId}', { params: { path: { keyId } } })),
  devices: () => result(client.GET('/v1/devices')),
  createDevicePairing: () => result(client.POST('/v1/devices/pairings')),
  updateDevice: (deviceId: string, body: { name?: string; previews?: boolean }) =>
    result(client.PATCH('/v1/devices/{deviceId}', { params: { path: { deviceId } }, body })),
  revokeDevice: (deviceId: string) =>
    result(client.DELETE('/v1/devices/{deviceId}', { params: { path: { deviceId } } })),
  remoteMachines: () => result(client.GET('/v1/remote/machines')),
  createRemoteMachine: (body: { name: string }) =>
    result(client.POST('/v1/remote/machines', { body })),
  rotateRemoteMachineCredentials: (machineId: string) =>
    result(
      client.POST('/v1/remote/machines/{machineId}/rotate', {
        params: { path: { machineId } },
      }),
    ),
  updateRemoteMachine: (machineId: string) =>
    result(
      client.POST('/v1/remote/machines/{machineId}/update', {
        params: { path: { machineId } },
      }),
    ),
  deleteRemoteMachine: (machineId: string) =>
    result(client.DELETE('/v1/remote/machines/{machineId}', { params: { path: { machineId } } })),
  conversationSubagents: (profileId: string, sessionId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/sessions/{sessionId}/subagents', {
        params: { path: { profileId, sessionId } },
      }),
    ),
  createMemory: (profileId: string, body: MemoryInput) =>
    result(
      client.POST('/v1/profiles/{profileId}/memories', { params: { path: { profileId } }, body }),
    ),
  memoryMap: async (
    profileId: string,
    query: MapQuery,
    signal: AbortSignal,
  ): Promise<MemoryMap> => {
    const map: MemoryMap = { nodes: [], edges: [], pending: 0 };
    let after: string | undefined;
    do {
      const part: MemoryMap = await result(
        client.GET('/v1/profiles/{profileId}/memories/graph/map', {
          params: { path: { profileId }, query: { ...query, after } },
          signal,
        }),
      );
      if (!after) map.pending = part.pending;
      for (const node of part.nodes) map.nodes.push(node);
      for (const edge of part.edges) map.edges.push(edge);
      after = part.next;
    } while (after);
    const keys = new Set(map.nodes.map((n) => n.key));
    map.edges = map.edges.filter((e) => keys.has(e.target));
    return map;
  },
  memoryGraph: (profileId: string, query: GraphQuery = {}) =>
    result(
      client.GET('/v1/profiles/{profileId}/memories/graph', {
        params: { path: { profileId }, query },
      }),
    ),
  searchMemories: (profileId: string, query: GraphQuery = {}) =>
    result(
      client.GET('/v1/profiles/{profileId}/memories/search', {
        params: { path: { profileId }, query },
      }),
    ),
  getMemory: (profileId: string, memoryKey: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/memories/{memoryKey}', {
        params: { path: { profileId, memoryKey } },
      }),
    ),
  memoryHistory: (profileId: string, memoryKey: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/memories/{memoryKey}/history', {
        params: { path: { profileId, memoryKey } },
      }),
    ),
  memoryEvidence: (profileId: string, memoryKey: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/memories/{memoryKey}/evidence', {
        params: { path: { profileId, memoryKey } },
      }),
    ),
  memoryRecalls: (profileId: string, memoryKey: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/memories/{memoryKey}/recalls', {
        params: { path: { profileId, memoryKey } },
      }),
    ),
  runMemories: (profileId: string, runId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/memories/run/{runId}', {
        params: { path: { profileId, runId } },
      }),
    ),
  createMemoryEdge: (
    profileId: string,
    body: Pick<MemoryEdge, 'source' | 'target' | 'relation' | 'strength'>,
  ) =>
    result(
      client.POST('/v1/profiles/{profileId}/memories/edges', {
        params: { path: { profileId } },
        body,
      }),
    ),
  deleteMemoryEdge: (profileId: string, edgeId: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/memories/edges/{edgeId}', {
        params: { path: { profileId, edgeId } },
      }),
    ),
  memoryConflicts: (profileId: string, query: GraphQuery = {}) =>
    result(
      client.GET('/v1/profiles/{profileId}/memories/conflicts', {
        params: { path: { profileId }, query },
      }),
    ),
  resolveMemoryConflict: (profileId: string, conflictId: string, body: MemoryResolution) =>
    result(
      client.POST('/v1/profiles/{profileId}/memories/conflicts/{conflictId}/resolve', {
        params: { path: { profileId, conflictId } },
        body,
      }),
    ),
  mergeMemories: (profileId: string, body: MemoryMerge) =>
    result(
      client.POST('/v1/profiles/{profileId}/memories/merge', {
        params: { path: { profileId } },
        body,
      }),
    ),
  memories: (profileId: string) =>
    result(client.GET('/v1/profiles/{profileId}/memories', { params: profile(profileId) })),
  forget: (profileId: string, memoryKey: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/memories/{memoryKey}', {
        params: { path: { profileId, memoryKey } },
      }),
    ),
  editMemory: (
    profileId: string,
    memoryKey: string,
    content: string,
    expectedVersion: number,
    fields?: Pick<MemoryInput, 'kind' | 'title' | 'aliases' | 'importance'>,
  ) =>
    result(
      client.PUT('/v1/profiles/{profileId}/memories/{memoryKey}', {
        params: { path: { profileId, memoryKey } },
        body: { content, expectedVersion, ...fields },
      }),
    ),
  linkMemories: (profileId: string, memoryKey: string, linkedKey: string) =>
    result(
      client.PUT('/v1/profiles/{profileId}/memories/{memoryKey}/links/{linkedKey}', {
        params: { path: { profileId, memoryKey, linkedKey } },
      }),
    ),
  setMemoryProjects: (profileId: string, memoryKey: string, projectIds: string[]) =>
    result(
      client.PUT('/v1/profiles/{profileId}/memories/{memoryKey}/projects', {
        params: { path: { profileId, memoryKey } },
        body: { projectIds },
      }),
    ),
  unlinkMemories: (profileId: string, memoryKey: string, linkedKey: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/memories/{memoryKey}/links/{linkedKey}', {
        params: { path: { profileId, memoryKey, linkedKey } },
      }),
    ),
  /** How much of the Claude and Codex subscription windows is used, for every agent at once. */
  subscriptionUsage: () => result(client.GET('/v1/subscription-usage')),
  schedules: (profileId: string) =>
    result(client.GET('/v1/profiles/{profileId}/schedules', { params: profile(profileId) })),
  createSchedule: (profileId: string, body: ScheduleInput) =>
    result(client.POST('/v1/profiles/{profileId}/schedules', { params: profile(profileId), body })),
  updateSchedule: (profileId: string, scheduleId: string, body: SchedulePatch) =>
    result(
      client.PATCH('/v1/profiles/{profileId}/schedules/{scheduleId}', {
        params: { path: { profileId, scheduleId } },
        body,
      }),
    ),
  deleteSchedule: (profileId: string, scheduleId: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/schedules/{scheduleId}', {
        params: { path: { profileId, scheduleId } },
      }),
    ),
  scheduleHistory: (profileId: string, scheduleId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/schedules/{scheduleId}/history', {
        params: { path: { profileId, scheduleId } },
      }),
    ),
  settings: () => result(client.GET('/v1/settings')),
  updateSettings: (body: {
    timeZone?: string | null;
    newChatProtection?: 'ask' | 'auto' | 'full';
    telemetry?: boolean;
  }) => result(client.PUT('/v1/settings', { body })),
  /**
   * The panel's counts of its own use, through this client like any other call, so with the
   * owner's credential. `leaving` asks for `keepalive`, so a report sent as the page closes still
   * goes; only then, since a host that forwards requests by a scheme of its own may refuse it.
   */
  reportPanelUsage: (body: PanelUsage, leaving = false) =>
    result(client.POST('/v1/telemetry/panel-usage', { body, keepalive: leaving })),
  runSchedule: (profileId: string, scheduleId: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/schedules/{scheduleId}/run', {
        params: { path: { profileId, scheduleId } },
      }),
    ),
  skills: (profileId: string) =>
    result(client.GET('/v1/profiles/{profileId}/skills', { params: { path: { profileId } } })),
  builtinSkills: (profileId: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/built-in-skills', { params: { path: { profileId } } }),
    ),
  createSkill: (
    profileId: string,
    body: { name: string; description: string; instructions: string },
  ) =>
    result(
      client.POST('/v1/profiles/{profileId}/skills', { params: { path: { profileId } }, body }),
    ),
  updateSkill: (
    profileId: string,
    name: string,
    body: { description?: string; instructions?: string; expectedVersion?: number },
  ) =>
    result(
      client.PATCH('/v1/profiles/{profileId}/skills/{name}', {
        params: { path: { profileId, name } },
        body,
      }),
    ),
  deleteSkill: (profileId: string, name: string) =>
    result(
      client.DELETE('/v1/profiles/{profileId}/skills/{name}', {
        params: { path: { profileId, name } },
      }),
    ),
  setSkillEnabled: (profileId: string, name: string, enabled: boolean) =>
    result(
      client.PUT('/v1/profiles/{profileId}/skills/{name}/enabled', {
        params: { path: { profileId, name } },
        body: { enabled },
      }),
    ),
  importSkill: (profileId: string, url: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/skills/import', {
        params: { path: { profileId } },
        body: { url },
      }),
    ),
  skillUpstream: (profileId: string, name: string) =>
    result(
      client.GET('/v1/profiles/{profileId}/skills/{name}/upstream', {
        params: { path: { profileId, name } },
      }),
    ),
  updateSkillFromSource: (profileId: string, name: string) =>
    result(
      client.POST('/v1/profiles/{profileId}/skills/{name}/update', {
        params: { path: { profileId, name } },
      }),
    ),
});
