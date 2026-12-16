import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { type AgentMemory, type MemoryWrite, memoryMutations } from '../../queries/memories';
import { Markdown } from '../chat/Markdown';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { fieldClassName } from '../ui/fieldStyle';
import { InputField } from '../ui/InputField';
import { Segmented } from '../ui/Segmented';

type Lifetime = 'keep' | 'flash' | 'permanent';

export function MemoryEditor({
  gatewayId,
  agentId,
  memory,
  onCancel,
  onSaved,
}: {
  gatewayId: string;
  agentId: string;
  memory?: AgentMemory;
  onCancel: () => void;
  onSaved: (key: string) => void;
}) {
  const client = useQueryClient();
  const save = useMutation(memoryMutations(client, gatewayId, agentId).save);
  const [base] = useState(memory);
  const [key, setKey] = useState(memory?.key ?? '');
  const [content, setContent] = useState(memory?.content ?? '');
  const [lifetime, setLifetime] = useState<Lifetime>(memory ? 'keep' : 'permanent');
  const [duration, setDuration] = useState('24');
  const [preview, setPreview] = useState(false);
  const contentId = useId();
  const hours = Number(duration);
  const valid =
    /^[a-z0-9_-]{1,100}$/.test(key) &&
    content.trim() &&
    !content.includes('\0') &&
    (lifetime !== 'flash' || (Number.isInteger(hours) && hours >= 1 && hours <= 24));
  const changed = !base || content !== base.content || lifetime !== 'keep';
  const options: readonly { value: Lifetime; label: string }[] = base?.expiresAt
    ? [
        { value: 'keep', label: 'Keep expiry' },
        { value: 'flash', label: 'Renew' },
        { value: 'permanent', label: 'Permanent' },
      ]
    : [
        { value: 'permanent', label: 'Permanent' },
        { value: 'flash', label: 'Flash' },
      ];

  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid || !changed || save.isPending) return;
        const body: MemoryWrite = { content, mode: base ? 'update' : 'create' };
        if (lifetime !== 'keep') body.flash = lifetime === 'flash';
        if (lifetime === 'flash') body.expiresInHours = hours;
        save.mutate(
          { key, body },
          {
            onSuccess: (record) => onSaved(record.key),
          },
        );
      }}
    >
      {!base ? (
        <InputField
          label="Memory key"
          placeholder="meeting-preferences"
          maxLength={100}
          required
          hint="Use lowercase letters, digits, hyphens, or underscores."
          pattern="[a-z0-9_\\-]{1,100}"
          spellCheck={false}
          autoCapitalize="none"
          disabled={save.isPending}
          value={key}
          onChange={(event) => setKey(event.currentTarget.value)}
        />
      ) : null}
      {!base || base.expiresAt ? (
        <div className="grid min-w-0 justify-items-start gap-2">
          <span className="text-sm font-medium">Lifetime</span>
          <Segmented
            label="Memory lifetime"
            value={lifetime}
            options={options}
            onChange={setLifetime}
          />
          {lifetime === 'flash' ? (
            <InputField
              label="Hours until expiry"
              type="number"
              required
              min={1}
              max={24}
              step={1}
              value={duration}
              onChange={(event) => setDuration(event.currentTarget.value)}
            />
          ) : null}
        </div>
      ) : null}
      <div className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={preview ? undefined : contentId} className="text-sm font-medium">
            Content
          </label>
          <Segmented
            label="Content view"
            value={preview ? 'preview' : 'edit'}
            options={[
              { value: 'edit', label: 'Markdown' },
              { value: 'preview', label: 'Preview' },
            ]}
            onChange={(next) => setPreview(next === 'preview')}
          />
        </div>
        {preview ? (
          <Card className="min-h-40">
            {content ? (
              <Markdown text={content} />
            ) : (
              <p className="text-sm text-muted">No content to preview.</p>
            )}
          </Card>
        ) : (
          <textarea
            id={contentId}
            className={`${fieldClassName} min-h-40 resize-y py-2 font-mono`}
            rows={10}
            maxLength={4000}
            value={content}
            disabled={save.isPending}
            onChange={(event) => setContent(event.currentTarget.value)}
          />
        )}
      </div>
      {save.isError ? (
        <p role="alert" className="text-sm text-bad-ink">
          {save.error.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="field"
          variant="ghost"
          disabled={save.isPending}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          size="field"
          variant="primary"
          className="ml-auto"
          disabled={!valid || !changed || save.isPending}
        >
          {save.isPending ? 'Saving…' : base ? 'Save memory' : 'Create memory'}
        </Button>
      </div>
    </form>
  );
}
