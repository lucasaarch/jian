import type { Agent } from './agent.js';
import type { AgentRepository } from './ports.js';

export interface ReadAgentsUseCase {
  list(tenantId: string): Promise<Agent[]>;
  find(tenantId: string, id: string): Promise<Agent>;
}

export class ReadAgents implements ReadAgentsUseCase {
  constructor({ agentRepository }: { agentRepository: AgentRepository }) {
    this.repository = agentRepository;
  }

  private readonly repository: AgentRepository;

  list(tenantId: string): Promise<Agent[]> {
    return this.repository.list(tenantId);
  }

  async find(tenantId: string, id: string): Promise<Agent> {
    const agent = await this.repository.find(tenantId, id);
    if (!agent) throw new AgentNotFoundError();
    return agent;
  }
}

export class AgentNotFoundError extends Error {
  constructor() {
    super('Agent not found.');
    this.name = 'AgentNotFoundError';
  }
}
