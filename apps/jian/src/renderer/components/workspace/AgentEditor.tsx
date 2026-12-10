import type { CreateAgentData, GetAgentResponse } from '@jian/protocol';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { agentQuery, updateAgentMutation } from '../../queries/agents';
import { Button } from '../ui/Button';
import { Page } from '../ui/Page';

type Fields = Pick<CreateAgentData['body'], 'name' | 'description' | 'instructions'>;
type SaveAgent = (gatewayId: string, agentId: string) => void;
const fieldClass =
  'w-full rounded-xl border border-glass-edge bg-glass px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-accent';

function AgentForm({
  agent,
  onSubmit,
  busy,
  error,
}: {
  agent: GetAgentResponse;
  onSubmit: (values: Fields) => void;
  busy: boolean;
  error: Error | null;
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSubmit({
      name: String(form.get('name') ?? '').trim(),
      description: String(form.get('description') ?? '').trim() || null,
      instructions: String(form.get('instructions') ?? '').trim() || null,
    });
  }

  return (
    <form className="grid max-w-xl gap-5" onSubmit={submit}>
      <label className="grid gap-2 text-sm">
        Name
        <input
          name="name"
          defaultValue={agent.name}
          maxLength={80}
          required
          className={fieldClass}
        />
      </label>
      <label className="grid gap-2 text-sm">
        Description
        <textarea
          name="description"
          defaultValue={agent.description ?? ''}
          maxLength={500}
          rows={3}
          className={fieldClass}
        />
      </label>
      <label className="grid gap-2 text-sm">
        Instructions
        <textarea
          name="instructions"
          defaultValue={agent.instructions ?? ''}
          maxLength={20_000}
          rows={6}
          className={fieldClass}
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {error.message}
        </p>
      ) : null}
      <Button type="submit" variant="primary" className="justify-self-start" disabled={busy}>
        Save changes
      </Button>
    </form>
  );
}

export function EditAgentPage({
  gatewayId,
  agentId,
  name,
  onSaved,
}: {
  gatewayId: string;
  agentId: string;
  name: string;
  onSaved: SaveAgent;
}) {
  const agent = useQuery(agentQuery(gatewayId, agentId));
  const update = useMutation(updateAgentMutation(gatewayId));
  const back = () => onSaved(gatewayId, agentId);

  return (
    <Page title="Settings" breadcrumb outer={{ label: name, onGo: back }}>
      {agent.data ? (
        <AgentForm
          agent={agent.data}
          busy={update.isPending}
          error={update.error}
          onSubmit={(changes) => update.mutate({ id: agentId, changes }, { onSuccess: back })}
        />
      ) : agent.isError ? (
        <div className="grid justify-items-start gap-3">
          <p role="alert" className="text-sm text-bad">
            {agent.error.message}
          </p>
          <Button type="button" onClick={() => void agent.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <p role="status" className="text-sm text-muted">
          Loading settings…
        </p>
      )}
    </Page>
  );
}
