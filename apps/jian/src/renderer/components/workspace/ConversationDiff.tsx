import { FileCode, GitBranch, Search, WrapText, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { parsePatch } from '../../lib/chat/diff';
import { ToolbarItem } from '../shell/slots';
import { EmptyState } from '../ui/EmptyState';
import { ToolbarButton } from '../ui/ToolbarButton';

export function ConversationDiff({ patch, onClose }: { patch: string; onClose: () => void }) {
  const files = useMemo(() => parsePatch(patch), [patch]);
  const [filter, setFilter] = useState('');
  const [wrap, setWrap] = useState(false);
  const shown = files.filter(({ path }) =>
    path.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const added = files.reduce((total, file) => total + file.added, 0);
  const removed = files.reduce((total, file) => total + file.removed, 0);

  return (
    <>
      <ToolbarItem placement="start">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <GitBranch size={14} className="shrink-0 text-muted" aria-hidden />
          <span className="truncate">Changes</span>
          <span className="shrink-0 text-good">+{added}</span>
          <span className="shrink-0 text-bad">−{removed}</span>
        </div>
      </ToolbarItem>
      <ToolbarItem placement="end">
        <ToolbarButton
          icon={WrapText}
          label="Wrap lines"
          pressed={wrap}
          onClick={() => setWrap(!wrap)}
        />
        <ToolbarButton icon={X} label="Close changes" onClick={onClose} />
      </ToolbarItem>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="px-3 pb-2">
          <label className="flex items-center gap-2 rounded-control border border-glass-edge px-2 text-muted">
            <Search size={14} aria-hidden />
            <input
              aria-label="Filter changed files"
              placeholder="Filter files"
              className="h-7 min-w-0 flex-1 bg-transparent text-xs text-ink"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto px-3 pb-3">
          {!shown.length ? (
            <EmptyState
              placement="section"
              title={files.length ? 'No matching files' : 'No changes to show'}
            />
          ) : null}
          {shown.map((file) => (
            <details open key={file.offset} className="rounded-control border border-glass-edge">
              <summary className="cursor-pointer rounded-t-control bg-glass-hover px-2.5 py-2 text-xs">
                <span className="ml-1 inline-flex max-w-[calc(100%-1.5rem)] items-center gap-2 align-middle">
                  <FileCode size={14} className="shrink-0 text-muted" aria-hidden />
                  <span className="truncate font-mono" title={file.path}>
                    {file.path}
                  </span>
                  <span className="shrink-0 text-good">+{file.added}</span>
                  <span className="shrink-0 text-bad">−{file.removed}</span>
                </span>
              </summary>
              <div className="overflow-x-auto font-mono text-xs leading-5">
                {file.metadata.length ? (
                  <p className="px-3 py-1 text-muted">{file.metadata.join(' · ')}</p>
                ) : null}
                {file.hunks.map((hunk) => (
                  <div key={hunk.offset} className={wrap ? '' : 'min-w-max'}>
                    <p className="bg-glass-hover px-3 py-0.5 text-muted">{hunk.heading}</p>
                    {hunk.lines.map((line) => (
                      <div
                        key={line.offset}
                        className={`grid grid-cols-[3.25rem_minmax(0,1fr)] ${line.kind === 'add' ? 'bg-glass-hover' : ''}`}
                      >
                        <span
                          className={`sticky left-0 select-none border-l-[3px] bg-surface pr-3 text-right tabular-nums ${
                            line.kind === 'add'
                              ? 'border-good text-good'
                              : line.kind === 'remove'
                                ? 'border-bad text-bad'
                                : 'border-transparent text-muted'
                          }`}
                        >
                          {line.number}
                        </span>
                        <code
                          className={
                            wrap ? 'whitespace-pre-wrap wrap-anywhere pr-3' : 'whitespace-pre pr-3'
                          }
                        >
                          {line.text || ' '}
                        </code>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </details>
          ))}
        </div>
      </div>
    </>
  );
}
