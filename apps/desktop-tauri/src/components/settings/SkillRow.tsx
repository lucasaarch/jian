import { Eye } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../ActionMenu';
import { Switch } from '../Switch';
import { Row, RowTitle } from './parts';

/** One skill: what it says is a click away, and whether it is on is what is beside it. */
export function SkillRow({
  name,
  on,
  off,
  actions = [],
  onRead,
  onSwitch,
}: {
  name: string;
  on: boolean;
  /** Why it is off and stays so here. */
  off?: string;
  /** What may be done to it, apart from reading it. */
  actions?: MenuAction[];
  onRead: () => void;
  onSwitch: (on: boolean) => void;
}) {
  return (
    <Row
      title={
        <span className={`transition-colors ${on && !off ? '' : 'text-muted'}`}>
          <RowTitle onOpen={onRead}>{name}</RowTitle>
        </span>
      }
    >
      {/* Only of the row one is at, so the list is names and switches. */}
      <div className="flex items-center opacity-0 transition-opacity group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100">
        <button
          type="button"
          aria-label={`Read ${name}`}
          title="Read"
          onClick={onRead}
          className="grid size-8 shrink-0 cursor-default place-items-center rounded-full text-muted outline-none transition-colors hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Eye size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
        {actions.length > 0 ? <ActionMenu label={`More about ${name}`} actions={actions} /> : null}
      </div>
      <span title={off} className="flex">
        <Switch label={name} checked={on && !off} disabled={Boolean(off)} onChange={onSwitch} />
      </span>
    </Row>
  );
}
