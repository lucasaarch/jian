import type { AgentSummary, ConnectorScopeView } from '@jian/protocol';
import { AgentFace } from '../AgentFace';
import { Segmented } from '../Segmented';
import { Switch } from '../Switch';

/** Who gets a server: every agent, or the ones that are picked. */
export function McpScopeField({
  agents,
  scope,
  onChange,
}: {
  agents: AgentSummary[];
  scope: ConnectorScopeView;
  onChange: (scope: ConnectorScopeView) => void;
}) {
  const chosen = scope.type === 'agents' ? scope.agents : [];
  const flip = (id: string, on: boolean) =>
    onChange({
      type: 'agents',
      agents: on ? [...chosen, id] : chosen.filter((one) => one !== id),
    });

  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <span className="text-[13px] font-medium">Who gets it</span>
      <Segmented
        label="Who gets it"
        value={scope.type}
        options={[
          { value: 'shared', label: 'Every agent' },
          { value: 'agents', label: 'Only some' },
        ]}
        onChange={(type) => onChange(type === 'shared' ? { type } : { type, agents: chosen })}
      />
      {scope.type === 'agents' ? (
        <div className="grid max-h-56 grid-cols-1 divide-y divide-glass-edge overflow-y-auto rounded-xl border border-glass-edge">
          {agents.map(({ id, name, avatar }) => (
            <div key={id} className="flex min-h-12 items-center gap-3 px-3.5 py-2">
              <AgentFace agent={{ name, avatar }} className="size-7 text-xs" />
              <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
              <Switch label={name} checked={chosen.includes(id)} onChange={(on) => flip(id, on)} />
            </div>
          ))}
          {agents.length === 0 ? (
            <p className="px-3.5 py-3 text-[13px] text-muted">There are no agents yet.</p>
          ) : null}
        </div>
      ) : (
        <small className="text-xs leading-snug text-muted">
          Every agent of the workspace, also those made later.
        </small>
      )}
    </div>
  );
}
