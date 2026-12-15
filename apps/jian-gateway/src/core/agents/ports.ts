import type { Agent, NewAgent } from './agent.js';

export interface AgentRepository {
  create(tenantId: string, agent: NewAgent): Promise<Agent>;
  list(tenantId: string): Promise<Agent[]>;
  find(tenantId: string, id: string): Promise<Agent | null>;
  readInstructions(
    tenantId: string,
    id: string,
  ): Promise<{ instructions: string; version: number } | null>;
  /** Apply a synchronous change to the latest revision under the agent row lock. */
  update(
    tenantId: string,
    id: string,
    change: (current: Agent, version: number) => NewAgent,
  ): Promise<Agent | null>;
  delete(tenantId: string, id: string): Promise<boolean>;
}
