import type { McpToolView } from '@jian/protocol';
import { useState } from 'react';
import { Button } from '../Button';
import { OverlayActions } from '../Overlay';
import { SearchField } from '../SearchField';
import { Switch } from '../Switch';

/** The tools that match what was typed, in the name or in what the model reads of them. */
export function matching(tools: McpToolView[], typed: string): McpToolView[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  return tools.filter(({ name, description }) => {
    const text = `${name} ${description}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

const link =
  'rounded-full px-2.5 py-1 text-[13px] text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted';

/**
 * Chooses among the tools of one server. A server may offer hundreds, so the list narrows to what
 * is searched, says how many are on, and turns on or off what is shown at once. Made anew when
 * the tools arrive, so it starts from what the agent has.
 */
export function McpToolPicker({
  tools,
  chosen,
  busy,
  onSave,
  onOpenChange,
}: {
  tools: McpToolView[];
  /** What the agent has now; `null` is every tool. */
  chosen: string[] | null;
  busy: boolean;
  onSave: (tools: string[] | null) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const [picked, setPicked] = useState(
    () => new Set(chosen === null ? tools.map(({ name }) => name) : chosen),
  );
  const [typed, setTyped] = useState('');
  const shown = matching(tools, typed);
  const searching = typed.trim() !== '';
  const on = tools.filter(({ name }) => picked.has(name)).length;
  const shownOn = shown.filter(({ name }) => picked.has(name)).length;
  const all = on === tools.length;
  const none = on === 0;
  const set = (names: string[], value: boolean) => {
    const next = new Set(picked);
    for (const name of names) {
      if (value) next.add(name);
      else next.delete(name);
    }
    setPicked(next);
  };
  const scope = searching ? 'shown' : 'all';

  return (
    <>
      {tools.length > 0 ? (
        <>
          <SearchField label="Search tools" value={typed} autoFocus onChange={setTyped} />
          <div className="flex items-center justify-between gap-3">
            <p role="status" className="text-[13px] text-muted">
              {tools.length === 1 ? '1 tool' : `${on} of ${tools.length} on`}
              {searching ? ` · ${shown.length} shown` : ''}
            </p>
            <div className="flex items-center gap-1">
              <button
                type="button"
                className={link}
                disabled={shown.length === 0 || shownOn === shown.length}
                onClick={() =>
                  set(
                    shown.map(({ name }) => name),
                    true,
                  )
                }
              >
                {scope === 'shown' ? 'Turn shown on' : 'Turn all on'}
              </button>
              <button
                type="button"
                className={link}
                disabled={shownOn === 0}
                onClick={() =>
                  set(
                    shown.map(({ name }) => name),
                    false,
                  )
                }
              >
                {scope === 'shown' ? 'Turn shown off' : 'Turn all off'}
              </button>
            </div>
          </div>
        </>
      ) : null}
      <ul
        aria-label="Tools"
        className="grid max-h-[min(22rem,45dvh)] grid-cols-1 divide-y divide-glass-edge overflow-y-auto rounded-xl border border-glass-edge"
      >
        {shown.map(({ name, description }) => (
          <li key={name} className="flex min-h-12 items-center gap-3 px-3.5 py-2">
            <span className="grid min-w-0 flex-1">
              <span className="truncate text-sm">{name}</span>
              {description ? (
                <span className="line-clamp-2 text-xs text-muted">{description}</span>
              ) : null}
            </span>
            <Switch
              label={name}
              checked={picked.has(name)}
              onChange={(value) => set([name], value)}
            />
          </li>
        ))}
        {tools.length === 0 ? (
          <li className="px-3.5 py-3 text-[13px] text-muted">The server offers no tools.</li>
        ) : null}
        {tools.length > 0 && shown.length === 0 ? (
          <li className="px-3.5 py-6 text-center text-[13px] text-muted">
            No tool matches "{typed.trim()}".
          </li>
        ) : null}
      </ul>
      {none && tools.length > 0 ? (
        <p className="text-[13px] text-muted">To give none, switch the server off.</p>
      ) : null}
      <OverlayActions>
        <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="primary"
          disabled={busy || (none && tools.length > 0)}
          onClick={() =>
            onSave(
              all ? null : tools.filter(({ name }) => picked.has(name)).map(({ name }) => name),
            )
          }
        >
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </OverlayActions>
    </>
  );
}
