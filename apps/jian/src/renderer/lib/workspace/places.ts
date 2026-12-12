export type SettingsSection = 'general' | 'appearance' | 'defaults' | 'providers' | 'machines';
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
  | { kind: 'customize'; section: CustomizeSection; importing?: true }
  | { kind: 'settings'; section: SettingsSection };

export function workspacePlaceKey(place: WorkspacePlace) {
  switch (place.kind) {
    case 'agent':
      return [place.kind, place.gatewayId, place.agentId, place.conversationId ?? ''].join(':');
    case 'customize':
      return `${place.kind}:${place.section}${place.importing ? ':import' : ''}`;
    case 'settings':
      return `${place.kind}:${place.section}`;
    default:
      return place.kind;
  }
}
