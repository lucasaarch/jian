export type SettingsSection = 'general' | 'appearance' | 'defaults' | 'providers' | 'machines';
export type CustomizeSection = 'plugins' | 'skills';
export type AgentSection = 'defaults' | 'memories' | 'skills';

export type WorkspacePlace =
  | { kind: 'agents' }
  | {
      kind: 'agent';
      gatewayId: string;
      agentId: string;
      conversationId?: string;
    }
  | { kind: 'agent-page'; gatewayId: string; agentId: string; section: AgentSection }
  | { kind: 'artifacts' }
  | { kind: 'customize'; section: CustomizeSection; importing?: true; gatewayId?: string }
  | { kind: 'settings'; section: SettingsSection };

export function workspacePlaceKey(place: WorkspacePlace) {
  switch (place.kind) {
    case 'agent':
      return [place.kind, place.gatewayId, place.agentId, place.conversationId ?? ''].join(':');
    case 'agent-page':
      return JSON.stringify([place.kind, place.gatewayId, place.agentId, place.section]);
    case 'customize':
      return `${place.kind}:${place.section}${place.gatewayId ? `:${place.gatewayId}` : ''}${place.importing ? ':import' : ''}`;
    case 'settings':
      return `${place.kind}:${place.section}`;
    default:
      return place.kind;
  }
}
