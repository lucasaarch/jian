import type { AgentSummary } from '@jian/protocol';
import { useAgentModel } from '../hooks/useThreads';
import { SelectField } from './SelectField';

const SIZES = [50_000, 100_000, 200_000, 400_000];

/** At what size the agent's conversations are summarized. */
export function CompactAtField({ gatewayUrl, agent }: { gatewayUrl: string; agent: AgentSummary }) {
  // Read only: the conversation is what gives a model to an agent that came without one.
  const { chosen, choose } = useAgentModel(gatewayUrl, agent.id, false);
  if (!agent.canManage || !chosen?.model) return null;
  const { compactAt } = chosen;
  const sizes = compactAt && !SIZES.includes(compactAt) ? [...SIZES, compactAt] : SIZES;

  return (
    <SelectField
      label="Summarize conversations at"
      hint="Smaller costs less per message and forgets detail sooner."
      value={compactAt ?? ''}
      onChange={({ target }) =>
        choose({ ...chosen, compactAt: target.value ? Number(target.value) : null })
      }
    >
      <option value="">Automatic</option>
      {sizes.map((size) => (
        <option key={size} value={size}>
          {size.toLocaleString('en-US')} tokens
        </option>
      ))}
    </SelectField>
  );
}
