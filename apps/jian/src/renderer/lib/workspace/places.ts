export type SettingsSection = 'general' | 'updates' | 'providers' | 'machines';
export type CustomizeSection = 'plugins' | 'skills';

export type WorkspacePlace =
  | { kind: 'agents' }
  | {
      kind: 'agent';
      gatewayId: string;
      agentId: string;
      conversationId?: string;
    }
  | { kind: 'artifacts' }
  | { kind: 'customize'; section: CustomizeSection }
  | { kind: 'settings'; section: SettingsSection };

export function workspacePlaceKey(place: WorkspacePlace) {
  switch (place.kind) {
    case 'agent':
      return [place.kind, place.gatewayId, place.agentId, place.conversationId ?? ''].join(':');
    case 'settings':
    case 'customize':
      return `${place.kind}:${place.section}`;
    default:
      return place.kind;
  }
}
