import type { McpServerView } from '../../lib/mcpServer';

const looks: Record<McpServerView['status'], { label: string; dot: string }> = {
  connected: { label: 'Connected', dot: 'bg-good' },
  checking: { label: 'Checking…', dot: 'bg-muted animate-pulse motion-reduce:animate-none' },
  needsSignIn: { label: 'Needs sign-in', dot: 'bg-accent' },
  failed: { label: 'Not connected', dot: 'bg-bad' },
};

/** Whether a server works, as far as the gateway knows, and how many tools it offers. */
export function McpStatusBadge({ server }: { server: McpServerView }) {
  const { label, dot } = looks[server.status];
  const tools = server.toolCount;
  return (
    <span
      className="flex shrink-0 items-center gap-2 text-xs text-muted"
      title={server.problem ?? undefined}
    >
      {tools !== null ? <span>{tools === 1 ? '1 tool' : `${tools} tools`}</span> : null}
      <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-glass-edge bg-glass-hover px-2.5">
        <span aria-hidden="true" className={`size-1.5 rounded-full ${dot}`} />
        {label}
      </span>
    </span>
  );
}
