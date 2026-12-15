import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { Schedule, ScheduleInput } from '../../api/schedules';
import type { WorkspaceAgent } from '../../hooks/workspace/useWorkspaceAgents';
import { useConversationModels } from '../../queries/chat-models';
import { conversationsQuery } from '../../queries/conversations';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { fieldClassName } from '../ui/fieldStyle';
import { InputField } from '../ui/InputField';
import { Segmented } from '../ui/Segmented';
import { Select } from '../ui/Select';

const localZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const timing = [
  { value: 'once', label: 'Once' },
  { value: 'recurring', label: 'Recurring' },
] as const;

function localTime(at?: string | null) {
  if (!at) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function ScheduleForm({
  agent,
  schedule,
  pending,
  error,
  onSave,
}: {
  agent: WorkspaceAgent;
  schedule?: Schedule;
  pending: boolean;
  error?: string;
  onSave: (input: ScheduleInput) => void;
}) {
  const [name, setName] = useState(schedule?.name ?? '');
  const [instruction, setInstruction] = useState(schedule?.instruction ?? '');
  const [mode, setMode] = useState<'once' | 'recurring'>(schedule?.cron ? 'recurring' : 'once');
  const [at, setAt] = useState(localTime(schedule?.at));
  const [cron, setCron] = useState(schedule?.cron ?? '');
  const [timeZone, setTimeZone] = useState(schedule?.timeZone ?? localZone);
  const [conversationId, setConversationId] = useState(schedule?.conversationId ?? null);
  const [modelKey, setModelKey] = useState<string>();
  const [problem, setProblem] = useState('');
  const { data: conversations } = useQuery(conversationsQuery(agent.gatewayId, agent.id));
  const { data: models } = useConversationModels(agent.gatewayId);
  const existingModel = schedule?.model;
  const initialModel = existingModel
    ? models.find(
        (model) =>
          model.modelId === existingModel.modelId && model.accountId === existingModel.accountId,
      )?.key
    : undefined;
  const chosen = modelKey ?? initialModel ?? 'default';

  function save() {
    if (!name.trim() || !instruction.trim() || pending) return;
    let date: string | undefined;
    if (mode === 'once') {
      const input = new Date(at);
      if (!at || Number.isNaN(input.getTime())) {
        setProblem('Choose a date and time.');
        return;
      }
      date = input.toISOString();
    } else if (cron.trim().split(/\s+/).length !== 5) {
      setProblem('Enter a five-field cron expression.');
      return;
    }
    const model = models.find(({ key }) => key === chosen);
    setProblem('');
    onSave({
      name: name.trim(),
      instruction: instruction.trim(),
      enabled: schedule?.enabled ?? true,
      timeZone: mode === 'once' ? localZone : timeZone.trim(),
      conversationId,
      model: conversationId
        ? null
        : model
          ? { provider: model.provider, modelId: model.modelId, accountId: model.accountId }
          : chosen === 'default' && modelKey === undefined
            ? (existingModel ?? null)
            : null,
      ...(date ? { at: date } : { cron: cron.trim() }),
    });
  }

  return (
    <Card>
      <form
        className="grid min-w-0 gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <InputField
          label="Name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <label className="grid gap-1.5 text-sm font-medium">
          Instruction
          <textarea
            value={instruction}
            required
            rows={5}
            className={`${fieldClassName} py-2`}
            onChange={(event) => setInstruction(event.target.value)}
          />
        </label>
        <Segmented label="Schedule timing" value={mode} options={timing} onChange={setMode} />
        {mode === 'once' ? (
          <InputField
            label="Date and time"
            type="datetime-local"
            value={at}
            required
            hint={localZone}
            onChange={(event) => setAt(event.target.value)}
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <InputField
              label="Cron expression"
              placeholder="0 9 * * 1-5"
              value={cron}
              required
              onChange={(event) => setCron(event.target.value)}
            />
            <InputField
              label="Time zone"
              placeholder="America/New_York"
              value={timeZone}
              required
              onChange={(event) => setTimeZone(event.target.value)}
            />
          </div>
        )}
        <Select
          label="Conversation"
          look="field"
          value={conversationId ?? 'new'}
          options={[
            { value: 'new', label: 'Start a new conversation each time' },
            ...(conversations ?? [])
              .filter(({ archived, id }) => !archived || id === conversationId)
              .map(({ id, title }) => ({
                value: id,
                label: title || 'Untitled conversation',
              })),
          ]}
          onChange={(next) => setConversationId(next === 'new' ? null : next)}
        />
        {!conversationId ? (
          <Select
            label="Conversation model"
            look="field"
            value={chosen}
            options={[
              { value: 'default', label: 'Agent default' },
              ...models.map(({ key, label }) => ({ value: key, label })),
            ]}
            onChange={setModelKey}
          />
        ) : null}
        {problem || error ? (
          <p role="alert" className="text-sm text-bad">
            {problem || error}
          </p>
        ) : null}
        <Button type="submit" className="w-fit" variant="primary" disabled={pending}>
          {schedule ? 'Save schedule' : 'Create schedule'}
        </Button>
      </form>
    </Card>
  );
}
