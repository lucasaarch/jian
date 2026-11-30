import type { AgentModelView, ModelSummary } from '@jian/protocol';
import { Zap } from 'lucide-react';

/** Faster answers at a higher price, on or off. Nothing for a model that has no such mode. */
export function FastToggle({
  model,
  chosen,
  onChange,
}: {
  model: ModelSummary | undefined;
  chosen: AgentModelView | undefined;
  onChange: (fast: boolean) => void;
}) {
  if (!model?.fast || !chosen) return null;
  const { fast } = chosen;

  return (
    <button
      type="button"
      aria-label="Fast"
      aria-pressed={fast}
      title={fast ? 'Fast is on: quicker, at a higher price' : 'Fast is off'}
      onClick={() => onChange(!fast)}
      className="grid size-8 shrink-0 place-items-center rounded-full text-muted outline-none transition-[background-color,color,scale] hover:bg-glass-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-accent active:scale-94 aria-pressed:bg-glass-press aria-pressed:text-ink motion-reduce:transition-none"
    >
      <Zap
        size={15}
        aria-hidden="true"
        className={`transition-[fill] ${fast ? 'fill-current' : 'fill-transparent'}`}
      />
    </button>
  );
}
