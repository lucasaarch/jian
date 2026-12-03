import type { RunView } from '@jian/protocol';
import { isActive } from './thread';

/** How many agents are at work. An agent and its subagents are one. */
export const workingAgents = (runs: RunView[]): number =>
  new Set(runs.filter(isActive).map(({ agentId }) => agentId)).size;
