import type { AgentRoleId } from './roles';

export interface IdentityDraft {
  name: string;
  avatar: string | null;
  roleId: AgentRoleId | null;
}
