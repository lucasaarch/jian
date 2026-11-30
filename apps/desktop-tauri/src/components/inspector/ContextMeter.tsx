import type { ThreadContext } from '@jian/protocol';
import { cost, percent, tokens } from '../../lib/format';
import { Nothing, quiet, Section } from './Section';

/** How full the conversation is, how much of that was read from the cache, and what it all took. */
export function ContextMeter({
  context,
  working,
  onSummarize,
}: {
  context: ThreadContext;
  /** While the agent works it summarizes by itself. */
  working: boolean;
  onSummarize: () => void;
}) {
  const { latest, totals } = context;
  if (!latest)
    return (
      <Section title="Context">
        <Nothing>Nothing was said yet.</Nothing>
      </Section>
    );
  const { used, cached, limit } = latest;
  const full = limit ? percent(used, limit) : null;
  const read = totals.input + totals.cacheRead + totals.cacheWrite;
  const facts: [string, string][] = [
    ['Model calls', tokens(totals.calls)],
    ['Read', tokens(read)],
    ['From the cache', `${percent(totals.cacheRead, read)}%`],
    ['Written', tokens(totals.output)],
  ];
  // What has no price adds nothing to the sum, which is then not all of it.
  if (totals.unpricedCalls < totals.calls)
    facts.push([
      'At API prices',
      `${cost(totals.costMicrousd)}${totals.unpricedCalls > 0 ? ' or more' : ''}`,
    ]);

  return (
    <Section
      title="Context"
      action={
        <button type="button" className={quiet} disabled={working} onClick={onSummarize}>
          Summarize now
        </button>
      }
    >
      <p className="flex items-baseline gap-2">
        <span className="text-2xl font-semibold tabular-nums">
          {full === null ? tokens(used) : `${full}%`}
        </span>
        <span className="text-[13px] text-muted">
          {limit ? `${tokens(used)} of ${tokens(limit)} tokens` : 'tokens'}
        </span>
      </p>
      {limit ? (
        <>
          <meter
            aria-label="How full the conversation is"
            max={limit}
            value={Math.min(used, limit)}
            className="sr-only"
          />
          <div aria-hidden="true" className="flex h-2 overflow-hidden rounded-full bg-glass-press">
            <span
              style={{ width: `${percent(Math.min(cached, used), limit)}%` }}
              className="bg-accent/45 transition-[width] duration-500 motion-reduce:transition-none"
            />
            <span
              style={{ width: `${percent(Math.max(used - cached, 0), limit)}%` }}
              className="bg-accent transition-[width] duration-500 motion-reduce:transition-none"
            />
          </div>
        </>
      ) : null}
      <p className="text-xs leading-relaxed text-muted">
        {tokens(Math.min(cached, used))} came from the cache.
        {limit ? ' When it is full, what was said before is summarized.' : ''}
      </p>
      <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-2">
        {facts.map(([name, value]) => (
          <div key={name} className="grid min-w-0">
            <dt className="truncate text-xs text-muted">{name}</dt>
            <dd className="truncate text-sm tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
