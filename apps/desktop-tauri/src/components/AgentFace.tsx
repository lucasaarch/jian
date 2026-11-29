import type { AgentSummary } from '@jian/protocol';

export function AgentFace({
  agent,
  className = '',
}: {
  agent: Pick<AgentSummary, 'name' | 'avatar'>;
  className?: string;
}) {
  return (
    <span
      className={`grid shrink-0 place-items-center overflow-hidden rounded-full border border-glass-edge bg-glass-press text-ink ${className}`.trim()}
    >
      {agent.avatar ? (
        <img src={agent.avatar} alt="" className="size-full object-cover" />
      ) : (
        agent.name.charAt(0).toUpperCase()
      )}
    </span>
  );
}
