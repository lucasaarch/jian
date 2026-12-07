import type { AgentSummary } from '@jian/protocol';
import { ChevronRight } from 'lucide-react';
import { AgentFace } from '../AgentFace';
import { Dialog } from '../Dialog';
import { GroupedRow, GroupedRows } from '../GroupedRows';

/** Lets a person pick which bot should receive an example as an unsent draft. */
export function PluginExampleBotDialog({
  open,
  agents,
  onOpenChange,
  onChoose,
}: {
  open: boolean;
  agents: AgentSummary[];
  onOpenChange: (open: boolean) => void;
  onChoose: (agentId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Choose a bot" size="form">
      <div className="grid gap-4 p-6">
        <header className="grid gap-1 pr-8">
          <h2 className="text-lg font-semibold tracking-tight">Choose a bot</h2>
          <p className="text-sm leading-relaxed text-muted">
            Choose which bot should help with this request. It will be added to the conversation as
            a draft.
          </p>
        </header>
        {agents.length > 0 ? (
          <GroupedRows as="ul" aria-label="Choose a bot">
            {agents.map((agent) => (
              <li key={agent.id}>
                <GroupedRow
                  as="button"
                  type="button"
                  interactive
                  onClick={() => onChoose(agent.id)}
                  aria-label={`Choose ${agent.name}`}
                  className="w-full"
                >
                  <AgentFace agent={agent} className="size-9" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{agent.name}</span>
                    <span className="block truncate text-xs text-muted">{agent.description}</span>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted" />
                </GroupedRow>
              </li>
            ))}
          </GroupedRows>
        ) : (
          <p className="rounded-2xl border border-glass-edge px-4 py-6 text-center text-sm text-muted">
            Create a bot before using an example request.
          </p>
        )}
      </div>
    </Dialog>
  );
}
