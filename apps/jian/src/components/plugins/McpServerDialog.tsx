import type { McpServerView } from '../../lib/mcpServer';
import type { MenuAction } from '../ActionMenu';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { OverlayActions } from '../Overlay';
import { McpStatusBadge } from '../settings/McpStatusBadge';
import { PluginMark } from './PluginMark';

/**
 * One MCP server the owner added: how it is reached, whether it works, and what may be done to it.
 * Its tools are chosen per agent, in that agent's settings, so they are not chosen here.
 */
export function McpServerDialog({
  server,
  actions,
  open,
  onOpenChange,
}: {
  server: McpServerView;
  /** Edit, Sign in and Delete, as the MCP flow offers them. Each closes this dialog first. */
  actions: MenuAction[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={server.name} closeButton>
      <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-7">
        <header className="flex items-start gap-3">
          <PluginMark id="mcp" />
          <div className="grid min-w-0 gap-0.5">
            <h2 className="text-lg font-semibold tracking-tight">{server.name}</h2>
            <p className="text-sm text-muted wrap-anywhere">
              MCP server · {server.url ?? server.command}
            </p>
          </div>
        </header>
        <div className="grid gap-2">
          <McpStatusBadge server={server} />
          {server.status === 'failed' && server.problem ? (
            <p className="text-xs text-bad wrap-anywhere">{server.problem}</p>
          ) : null}
        </div>
        <p className="rounded-lg bg-ink/5 px-3 py-2.5 text-xs leading-relaxed text-muted">
          Every agent has its tools. Turn it off for an agent, or choose which of its tools that
          agent gets, in the agent's settings, under Plugins.
        </p>
        <OverlayActions>
          {actions.map(({ label, icon: Icon, danger, onSelect }) => (
            <Button
              key={label}
              type="button"
              className={danger ? 'text-bad' : undefined}
              onClick={() => {
                onOpenChange(false);
                onSelect();
              }}
            >
              <Icon size={14} aria-hidden="true" /> {label}
            </Button>
          ))}
        </OverlayActions>
      </div>
    </Dialog>
  );
}
