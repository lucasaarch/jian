export type SettingsSection = 'general' | 'appearance' | 'defaults' | 'providers' | 'machines';
export type CustomizeSection = 'plugins' | 'skills';
export const agentSections = {
  defaults: 'Agent defaults',
  memories: 'Memories',
  skills: 'Skills',
  channels: 'Channels',
  contacts: 'Contacts',
  schedules: 'Schedules',
} as const;

export type AgentSection = keyof typeof agentSections;

export function isAgentSection(value: string): value is AgentSection {
  return Object.hasOwn(agentSections, value);
}

export type WorkspacePlace =
  | { kind: 'agents' }
  | {
      kind: 'agent';
      gatewayId: string;
      agentId: string;
      conversationId?: string;
    }
  | { kind: 'agent-page'; gatewayId: string; agentId: string; section: AgentSection }
  | { kind: 'groups'; gatewayId?: string; groupId?: string; creating?: true }
  | { kind: 'artifacts' }
  | { kind: 'customize'; section: CustomizeSection; importing?: true; gatewayId?: string }
  | { kind: 'settings'; section: SettingsSection };

export function workspacePlaceKey(place: WorkspacePlace) {
  switch (place.kind) {
    case 'agent':
      return [place.kind, place.gatewayId, place.agentId, place.conversationId ?? ''].join(':');
    case 'agent-page':
      return JSON.stringify([place.kind, place.gatewayId, place.agentId, place.section]);
    case 'groups':
      return JSON.stringify([place.kind, place.gatewayId, place.groupId, place.creating]);
    case 'customize':
      return `${place.kind}:${place.section}${place.gatewayId ? `:${place.gatewayId}` : ''}${place.importing ? ':import' : ''}`;
    case 'settings':
      return `${place.kind}:${place.section}`;
    default:
      return place.kind;
  }
}
