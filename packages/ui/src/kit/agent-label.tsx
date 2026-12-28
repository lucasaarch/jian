import { AgentFace } from './face';

export function AgentLabel({ name, avatar }: { name: string; avatar?: string | null }) {
  return (
    <span
      className="inline-flex min-w-0 max-w-48 items-center gap-1.5 text-sm font-medium text-ink"
      title={name}
    >
      <AgentFace name={name} avatar={avatar} size={1.75} live />
      <span className="truncate">{name}</span>
    </span>
  );
}
