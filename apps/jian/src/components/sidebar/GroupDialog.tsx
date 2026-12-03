import type { AgentSummary } from '@jian/protocol';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { AgentFace } from '../AgentFace';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { InputField } from '../InputField';
import { OverlayActions } from '../Overlay';

export interface GroupDialogProps {
  open: boolean;
  title: string;
  /** The agents to choose from. */
  agents: AgentSummary[];
  /** Asks for a name too: the group is being made. */
  naming?: boolean;
  /** Who is in it now. */
  chosen?: string[];
  action: string;
  busy?: boolean;
  onSubmit: (group: { name: string; agentIds: string[] }) => void;
  onOpenChange: (open: boolean) => void;
}

/** Makes a group, or changes who is in it. Everyone in it answers when named with `@`. */
export function GroupDialog(props: GroupDialogProps) {
  const { open, title, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} closeButton={false}>
      <GroupForm {...props} />
    </Dialog>
  );
}

/** Made anew each time the dialog opens, so it starts from who is in the group. */
function GroupForm({
  title,
  agents,
  naming = false,
  chosen = [],
  action,
  busy = false,
  onSubmit,
  onOpenChange,
}: GroupDialogProps) {
  const [name, setName] = useState('');
  const [ids, setIds] = useState(chosen);
  const wanted = name.trim();
  const ready = ids.length > 0 && (!naming || wanted !== '');
  const toggle = (id: string) =>
    setIds((now) => (now.includes(id) ? now.filter((one) => one !== id) : [...now, id]));

  return (
    <form
      className="grid grid-cols-1 gap-4 p-7"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) onSubmit({ name: wanted, agentIds: ids });
      }}
    >
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {naming ? (
        <InputField
          label="Name"
          autoFocus
          autoComplete="off"
          maxLength={120}
          placeholder="Trip planning"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      ) : null}
      <fieldset className="grid min-w-0 grid-cols-1 gap-1">
        <legend className="pb-1.5 text-[13px] font-medium text-ink">Agents</legend>
        {agents.map((agent) => {
          const on = ids.includes(agent.id);
          return (
            <label
              key={agent.id}
              className="flex h-11 w-full min-w-0 cursor-default items-center gap-2.5 rounded-xl px-2 text-sm text-ink transition-colors hover:bg-glass-hover has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-accent"
            >
              <input
                type="checkbox"
                className="sr-only"
                checked={on}
                onChange={() => toggle(agent.id)}
              />
              <AgentFace agent={agent} mood="idle" className="size-7 text-xs" />
              <span className="min-w-0 flex-1 truncate">{agent.name}</span>
              <span
                aria-hidden="true"
                className={`grid size-5 shrink-0 place-items-center rounded-md border ${on ? 'border-transparent bg-accent text-canvas' : 'border-glass-edge'}`}
              >
                {on ? <Check size={13} strokeWidth={2.5} /> : null}
              </span>
            </label>
          );
        })}
      </fieldset>
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!ready || busy}>
          {action}
        </Button>
      </OverlayActions>
    </form>
  );
}
