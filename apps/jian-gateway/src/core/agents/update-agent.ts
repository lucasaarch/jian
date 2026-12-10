import type { Logger } from '../ports/index.js';
import { type Agent, type NewAgent, normalizeNewAgent } from './agent.js';
import type { AgentRepository } from './ports.js';
import { AgentNotFoundError } from './read-agents.js';

export interface UpdateAgentCommand {
  tenantId: string;
  id: string;
  changes: Partial<NewAgent>;
}

export interface UpdateAgentUseCase {
  execute(command: UpdateAgentCommand): Promise<Agent>;
}

export class UpdateAgent implements UpdateAgentUseCase {
  constructor({ agentRepository, logger }: { agentRepository: AgentRepository; logger: Logger }) {
    this.repository = agentRepository;
    this.logger = logger;
  }

  private readonly repository: AgentRepository;
  private readonly logger: Logger;

  async execute({ tenantId, id, changes }: UpdateAgentCommand): Promise<Agent> {
    const current = await this.repository.find(tenantId, id);
    if (!current) throw new AgentNotFoundError();

    const updated = await this.repository.update(
      tenantId,
      id,
      normalizeNewAgent({ ...current, ...changes }),
    );
    if (!updated) throw new AgentNotFoundError();

    this.logger.info('Agent updated', { agentId: updated.id });
    return updated;
  }
}
