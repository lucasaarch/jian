import type { AgentSummary } from '@jian/protocol';

export function ArrivalStep({ agent, existing }: { agent: AgentSummary; existing: boolean }) {
  return (
    <div className="mx-auto grid w-full max-w-md justify-items-center gap-6 py-6 text-center">
      <div className="grid size-24 place-items-center overflow-hidden rounded-full bg-hover text-3xl text-muted">
        {agent.avatar ? (
          <img src={agent.avatar} alt="" className="size-full object-cover" />
        ) : (
          agent.name.charAt(0).toUpperCase()
        )}
      </div>
      <div className="grid gap-2">
        <p className="text-xs font-medium uppercase tracking-[0.14em] text-muted">Jian</p>
        <h1 className="text-4xl font-medium tracking-tight">
          {existing ? 'Welcome back.' : 'This is the beginning.'}
        </h1>
      </div>
      <div className="grid gap-2">
        <p className="text-lg font-medium">{agent.name} is ready.</p>
        <p className="text-sm leading-relaxed text-muted">
          {existing ? 'Your existing agent is ready.' : 'Your first agent is set up.'}
        </p>
      </div>
    </div>
  );
}
