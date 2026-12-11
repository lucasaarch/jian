import type { StreamConversationData } from '@jian/protocol';

export type Effort = NonNullable<StreamConversationData['body']['reasoningEffort']>;

export const effortLabels: Record<Effort, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
};

export function isEffort(value: string): value is Effort {
  return Object.hasOwn(effortLabels, value);
}

const selectableEfforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;

export function availableEfforts(supported: readonly Effort[] = []) {
  return selectableEfforts.filter((level) => supported.includes(level));
}
