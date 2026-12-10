import type { Logger } from '../ports/index.js';
import type { AgentRepository } from './ports.js';
import { AgentNotFoundError } from './read-agents.js';

export interface DeleteAgentUseCase {
  execute(command: { tenantId: string; id: string }): Promise<void>;
}

export class DeleteAgent implements DeleteAgentUseCase {
  constructor({ agentRepository, logger }: { agentRepository: AgentRepository; logger: Logger }) {
    this.repository = agentRepository;
    this.logger = logger;
  }

  private readonly repository: AgentRepository;
  private readonly logger: Logger;

  async execute({ tenantId, id }: { tenantId: string; id: string }): Promise<void> {
    const deleted = await this.repository.delete(tenantId, id);
    if (!deleted) throw new AgentNotFoundError();
    this.logger.info('Agent deleted', { agentId: id });
  }
}
