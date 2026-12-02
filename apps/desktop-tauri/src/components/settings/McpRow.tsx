import { Plug, Replace } from 'lucide-react';
import type { ReactNode } from 'react';
import { ActionMenu, type MenuAction } from '../ActionMenu';
import { Row } from './parts';

/** One MCP server: its name, who gets it and, when it is in the place of another, that. */
export function McpRow({
  name,
  who,
  replaces,
  unused,
  actions,
}: {
  name: string;
  /** Who gets it, as it is said under the name. */
  who: string;
  /** What it takes the place of, said as a warning under the name. */
  replaces?: ReactNode;
  /** Why it is not used, where that is so. */
  unused?: ReactNode;
  actions: MenuAction[];
}) {
  return (
    <Row
      icon={
        <span className="grid size-6 shrink-0 place-items-center text-muted">
          <Plug size={18} strokeWidth={1.75} aria-hidden="true" />
        </span>
      }
      title={<span className={unused ? 'text-muted' : ''}>{name}</span>}
      note={
        <>
          <p>{who}</p>
          {replaces ? (
            <p className="flex items-start gap-1.5 text-ink">
              <Replace size={14} aria-hidden="true" className="mt-1 shrink-0" />
              <span>{replaces}</span>
            </p>
          ) : null}
          {unused ? <p>{unused}</p> : null}
        </>
      }
    >
      {actions.length > 0 ? (
        <div className="-mr-2">
          <ActionMenu label={`More about ${name}`} actions={actions} />
        </div>
      ) : null}
    </Row>
  );
}
