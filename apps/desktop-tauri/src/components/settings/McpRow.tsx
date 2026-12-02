import { Plug } from 'lucide-react';
import type { McpServerView } from '../../lib/mcpServer';
import { ActionMenu, type MenuAction } from '../ActionMenu';
import { McpStatusBadge } from './McpStatusBadge';
import { Row } from './parts';

/** The mark of an MCP server in every list of them. */
export const McpIcon = () => (
  <span className="grid size-6 shrink-0 place-items-center text-muted">
    <Plug size={18} strokeWidth={1.75} aria-hidden="true" />
  </span>
);

/**
 * One MCP server of the workspace: whether it works and what it offers. Which agent has it on is
 * for each agent to say.
 */
export function McpRow({ server, actions }: { server: McpServerView; actions: MenuAction[] }) {
  const { name, problem } = server;
  return (
    <Row
      icon={<McpIcon />}
      title={name}
      note={
        server.status === 'failed' && problem ? <span className="text-bad">{problem}</span> : null
      }
    >
      <McpStatusBadge server={server} />
      {actions.length > 0 ? (
        <div className="-mr-2">
          <ActionMenu label={`More about ${name}`} actions={actions} />
        </div>
      ) : null}
    </Row>
  );
}
