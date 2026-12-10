import type { Agent, NewAgent } from './agent.js';

export interface AgentRepository {
  create(tenantId: string, agent: NewAgent): Promise<Agent>;
  list(tenantId: string): Promise<Agent[]>;
  find(tenantId: string, id: string): Promise<Agent | null>;
  update(tenantId: string, id: string, agent: NewAgent): Promise<Agent | null>;
  delete(tenantId: string, id: string): Promise<boolean>;
}
