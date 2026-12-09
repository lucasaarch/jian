import type { Logger } from '../ports/index.js';
import { type Agent, type NewAgent, normalizeNewAgent } from './agent.js';
import type { AgentRepository } from './ports.js';

export interface CreateAgentUseCase {
  execute(command: CreateAgentCommand): Promise<Agent>;
}

export interface CreateAgentCommand extends NewAgent {
  tenantId: string;
}

export class CreateAgent implements CreateAgentUseCase {
  constructor({ agentRepository, logger }: { agentRepository: AgentRepository; logger: Logger }) {
    this.repository = agentRepository;
    this.logger = logger;
  }

  private readonly repository: AgentRepository;
  private readonly logger: Logger;

  async execute(command: CreateAgentCommand): Promise<Agent> {
    const agent = normalizeNewAgent(command);
    const created = await this.repository.create(command.tenantId, agent);
    this.logger.info('Agent created', { agentId: created.id, role: created.role });
    return created;
  }
}
