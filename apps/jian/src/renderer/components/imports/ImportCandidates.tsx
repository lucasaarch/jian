import type { PreviewLocalImportResponse } from '@jian/protocol';
import { BookOpen, Server } from 'lucide-react';
import { useId } from 'react';
import type { ImportOutcome } from '../../hooks/useLocalImport';
import { Card } from '../ui/Card';

type Candidate = PreviewLocalImportResponse[number];

function ImportCandidateRow({
  candidate: { id, name, kind, issue },
  checked,
  disabled,
  outcome,
  onToggle,
}: {
  candidate: Candidate;
  checked: boolean;
  disabled: boolean;
  outcome?: ImportOutcome;
  onToggle: (id: string, checked: boolean) => void;
}) {
  const messageId = useId();
  const Icon = kind === 'mcp' ? Server : BookOpen;
  const message = outcome === 'imported' ? 'Imported' : outcome === 'skipped' ? 'Skipped' : issue;

  return (
    <li className="min-w-0">
      <label className="flex min-w-0 cursor-pointer items-start gap-3 px-4 py-3 hover:bg-glass-hover has-disabled:cursor-default has-disabled:hover:bg-transparent">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled || Boolean(message)}
          aria-label={name}
          aria-describedby={message ? messageId : undefined}
          onChange={(event) => onToggle(id, event.currentTarget.checked)}
          className="mt-1 size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        />
        <Icon size={16} className="mt-1 shrink-0 text-muted" aria-hidden="true" />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="wrap-anywhere text-sm font-medium">{name}</span>
          <span className="text-xs text-muted">{kind === 'mcp' ? 'MCP server' : 'Skill'}</span>
          {message ? (
            <span id={messageId} className="wrap-anywhere text-xs text-muted">
              {message}
            </span>
          ) : null}
        </span>
      </label>
    </li>
  );
}

export function ImportCandidates({
  candidates,
  selection,
  outcomes,
  disabled = false,
  limitReached = false,
  onToggle,
}: {
  candidates: PreviewLocalImportResponse;
  selection: readonly string[];
  outcomes: ReadonlyMap<string, ImportOutcome>;
  disabled?: boolean;
  limitReached?: boolean;
  onToggle: (id: string, checked: boolean) => void;
}) {
  const headingId = useId();
  return (
    <section className="grid min-w-0 gap-2" aria-labelledby={headingId}>
      <h2 id={headingId} className="text-xs font-medium text-muted">
        MCP servers and skills
      </h2>
      <Card padding="none" className="overflow-hidden">
        <ul className="divide-y divide-glass-edge">
          {candidates.map((candidate) => {
            const checked = selection.includes(candidate.id);
            return (
              <ImportCandidateRow
                key={candidate.id}
                candidate={candidate}
                checked={checked}
                disabled={disabled || (limitReached && !checked)}
                outcome={outcomes.get(candidate.id)}
                onToggle={onToggle}
              />
            );
          })}
        </ul>
      </Card>
    </section>
  );
}
