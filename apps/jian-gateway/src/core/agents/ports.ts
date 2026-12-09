import type { Agent, NewAgent } from './agent.js';

export interface AgentRepository {
  create(tenantId: string, agent: NewAgent): Promise<Agent>;
}
