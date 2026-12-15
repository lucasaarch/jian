import { useId, useState } from 'react';
import type { Group } from '../../api/groups';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { Overlay, OverlayActions } from '../ui/Overlay';
import { Select } from '../ui/Select';

export function GroupSettings({
  group,
  agents,
  busy,
  error,
  onSave,
  onClose,
}: {
  group?: Group;
  agents: readonly WorkspaceAgent[];
  busy: boolean;
  error?: string;
  onSave: (name: string, agentIds: string[]) => void;
  onClose: () => void;
}) {
  const formId = useId();
  const [name, setName] = useState(group?.name ?? '');
  const [members, setMembers] = useState(group?.agentIds ?? []);
  const [open, setOpen] = useState(true);
  const title = group ? 'Edit group' : 'New group';
  const close = () => {
    if (!busy) setOpen(false);
  };

  return (
    <Overlay
      title={title}
      open={open}
      onOpenChange={(value) => {
        if (!value) close();
      }}
      onExitComplete={onClose}
      size="form"
    >
      <form
        id={formId}
        className="grid gap-4 p-7"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() && members.length && !busy) onSave(name.trim(), members);
        }}
      >
        <h2 className="pr-10 text-base font-semibold">{title}</h2>
        <InputField
          label="Group name"
          value={name}
          maxLength={120}
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
        <Select
          label="Group members"
          options={agents.map(({ id, name }) => ({ value: id, label: name }))}
          value={members}
          onChange={setMembers}
          disabled={busy}
          multiple
          look="field"
          placeholder="Choose agents"
          searchLabel="Search agents"
        />
        {error ? (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        ) : null}
        <OverlayActions>
          <Button type="button" variant="ghost" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            disabled={busy || !name.trim() || members.length === 0}
          >
            {group ? 'Save group' : 'Create group'}
          </Button>
        </OverlayActions>
      </form>
    </Overlay>
  );
}
