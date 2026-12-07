import { Eye } from 'lucide-react';
import type { ReactNode } from 'react';
import { ActionMenu, type MenuAction } from '../ActionMenu';
import { Switch } from '../Switch';
import { Row, RowTitle } from './parts';

/**
 * One thing an agent may be given, such as a skill: what it says is a click away, and whether it
 * is on is what is beside it. Without `onRead` there is nothing to read, as for an MCP server.
 */
export function SkillRow({
  icon,
  name,
  on,
  off,
  note,
  actions = [],
  onRead,
  onSwitch,
}: {
  /** The mark of what it is, before its name. */
  icon?: ReactNode;
  name: string;
  on: boolean;
  /** Why it is off and stays so here. */
  off?: string;
  /** What is worth saying under the name. */
  note?: ReactNode;
  /** What may be done to it, apart from reading it. */
  actions?: MenuAction[];
  onRead?: () => void;
  onSwitch?: (on: boolean) => void;
}) {
  const label = (
    <span className={`transition-colors ${on && !off ? '' : 'text-muted'}`}>
      {onRead ? <RowTitle onOpen={onRead}>{name}</RowTitle> : name}
    </span>
  );
  return (
    <Row icon={icon} title={label} note={note}>
      {/* Only of the row one is at, so the list is names and switches. */}
      <div className="flex items-center opacity-0 transition-opacity group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
        {onRead ? (
          <button
            type="button"
            aria-label={`Read ${name}`}
            title="Read"
            onClick={onRead}
            className="grid size-8 shrink-0 cursor-default place-items-center rounded-full text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Eye size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        ) : null}
        {actions.length > 0 ? <ActionMenu label={`More about ${name}`} actions={actions} /> : null}
      </div>
      {onSwitch ? (
        <span title={off} className="flex">
          <Switch label={name} checked={on && !off} disabled={Boolean(off)} onChange={onSwitch} />
        </span>
      ) : null}
    </Row>
  );
}
