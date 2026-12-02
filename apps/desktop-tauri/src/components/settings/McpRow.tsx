import { Plug } from 'lucide-react';
import { ActionMenu, type MenuAction } from '../ActionMenu';
import { Row } from './parts';

/** One MCP server of the workspace. Which agent has it on is for each agent to say. */
export function McpRow({ name, actions }: { name: string; actions: MenuAction[] }) {
  return (
    <Row
      icon={
        <span className="grid size-6 shrink-0 place-items-center text-muted">
          <Plug size={18} strokeWidth={1.75} aria-hidden="true" />
        </span>
      }
      title={name}
    >
      {actions.length > 0 ? (
        <div className="-mr-2">
          <ActionMenu label={`More about ${name}`} actions={actions} />
        </div>
      ) : null}
    </Row>
  );
}
