import type { ReasoningEffort } from '../lib/api';

const levels = {
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
} satisfies Record<ReasoningEffort, number>;

export function EffortIcon({ effort }: { effort: ReasoningEffort }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      {[1, 2, 3, 4, 5, 6].map((level) => (
        <rect
          key={level}
          x={0.875 + (level - 1) * 2.5}
          y={13 - level * 1.8}
          width="1.75"
          height={1 + level * 1.8}
          rx="0.875"
          opacity={level <= levels[effort] ? 1 : 0.24}
        />
      ))}
    </svg>
  );
}
