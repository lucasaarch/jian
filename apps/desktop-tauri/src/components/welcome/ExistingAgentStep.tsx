import type { AgentSummary } from '@jian/protocol';
import { Plus } from 'lucide-react';
import { Button } from '../Button';
import { SelectField } from '../SelectField';

interface ExistingAgentStepProps {
  agents: AgentSummary[];
  selectedAgentId: string;
  onSelectAgent: (id: string) => void;
  onCreate: () => void;
}

export function ExistingAgentStep({
  agents,
  selectedAgentId,
  onSelectAgent,
  onCreate,
}: ExistingAgentStepProps) {
  const selected = agents.find((agent) => agent.id === selectedAgentId) ?? agents[0];

  return (
    <div className="mx-auto grid w-full max-w-2xl gap-5">
      {agents.length > 1 ? (
        <SelectField
          label="Your agents"
          value={selected?.id ?? ''}
          onChange={(event) => onSelectAgent(event.target.value)}
        >
          {agents.map((agent) => (
            <option key={agent.id} value={agent.id}>
              {agent.name}
            </option>
          ))}
        </SelectField>
      ) : null}

      {selected ? (
        <div className="grid justify-items-center gap-4 rounded-2xl border border-glass-edge bg-glass-hover p-6 text-center">
          <div className="grid size-16 place-items-center overflow-hidden rounded-full bg-glass-press text-2xl text-muted">
            {selected.avatar ? (
              <img src={selected.avatar} alt="" className="size-full object-cover" />
            ) : (
              selected.name.charAt(0).toUpperCase()
            )}
          </div>
          <div className="grid gap-1">
            <h2 className="text-lg font-medium">{selected.name}</h2>
            <p className="text-sm text-muted">{selected.description || 'Your Jian agent'}</p>
          </div>
        </div>
      ) : null}

      <Button
        type="button"
        variant="ghost"
        className="mx-auto text-muted hover:text-ink"
        onClick={onCreate}
      >
        <Plus size={15} aria-hidden="true" /> Create a new agent
      </Button>
    </div>
  );
}
