import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link2, X } from 'lucide-react';
import { useState } from 'react';
import { type AgentMemory, memoryMutations } from '../../queries/memories';
import { Button } from '../ui/Button';
import { InputField } from '../ui/InputField';
import { ToolbarButton } from '../ui/ToolbarButton';

export function MemoryLinks({
  gatewayId,
  agentId,
  memory,
  onOpen,
}: {
  gatewayId: string;
  agentId: string;
  memory: AgentMemory;
  onOpen: (key: string) => void;
}) {
  const client = useQueryClient();
  const change = useMutation(memoryMutations(client, gatewayId, agentId).link);
  const [adding, setAdding] = useState(false);
  const [linkedKey, setLinkedKey] = useState('');
  const valid =
    /^[a-z0-9_-]{1,100}$/.test(linkedKey) &&
    linkedKey !== memory.key &&
    !memory.links.includes(linkedKey);
  return (
    <section aria-label="Linked memories" className="grid min-w-0 grid-cols-1 gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Linked memories</h3>
        {!adding && memory.links.length < 12 ? (
          <Button
            type="button"
            size="field"
            variant="ghost"
            onClick={() => {
              change.reset();
              setAdding(true);
            }}
          >
            <Link2 size={14} aria-hidden="true" /> Add link
          </Button>
        ) : null}
      </div>
      {memory.links.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {memory.links.map((key) => (
            <li
              key={key}
              className="flex min-w-0 max-w-full items-center rounded-control border border-glass-edge pl-2"
            >
              <button
                type="button"
                className="min-w-0 truncate text-sm text-muted hover:text-ink"
                title={key}
                onClick={() => onOpen(key)}
              >
                {key}
              </button>
              <ToolbarButton
                icon={X}
                label={`Unlink ${key}`}
                disabled={change.isPending}
                onClick={() => change.mutate({ key: memory.key, linkedKey: key, link: false })}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {adding ? (
        <form
          className="grid min-w-0 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || change.isPending) return;
            change.mutate(
              { key: memory.key, linkedKey, link: true },
              {
                onSuccess: () => {
                  setLinkedKey('');
                  setAdding(false);
                },
              },
            );
          }}
        >
          <InputField
            label="Linked memory key"
            required
            maxLength={100}
            autoCapitalize="none"
            spellCheck={false}
            value={linkedKey}
            onChange={(event) => setLinkedKey(event.currentTarget.value)}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              size="field"
              variant="ghost"
              disabled={change.isPending}
              onClick={() => {
                change.reset();
                setAdding(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" size="field" disabled={!valid || change.isPending}>
              Link memory
            </Button>
          </div>
        </form>
      ) : null}
      {change.isError ? (
        <p role="alert" className="text-sm text-bad-ink">
          {change.error.message}
        </p>
      ) : null}
    </section>
  );
}
