import type { ToolStep } from '../../lib/api';
import { activityCaption, toolSubject } from './activity-labels';
import type { ThoughtStep } from './thought-line';

const failures: Partial<Record<ToolStep['status'], string>> = {
  failed: 'Failed',
  refused: 'Refused by the server',
  uncertain: 'Outcome unknown',
  stopped: 'Did not finish',
};

function imagePrompt(step: ToolStep): string | undefined {
  if (step.toolName !== 'generate_image' || !step.input) return;
  try {
    const input: unknown = JSON.parse(step.input);
    if (
      input &&
      typeof input === 'object' &&
      'prompt' in input &&
      typeof input.prompt === 'string'
    ) {
      return input.prompt.trim().slice(0, 4_000) || undefined;
    }
  } catch {
    // A truncated input does not carry a readable prompt.
  }
}

/** One tool as a line of the Thought Line's trace, in the words the panel uses for it. */
export function thoughtOf(step: ToolStep, run?: string): ThoughtStep {
  const failed = failures[step.status];
  const prompt = imagePrompt(step);
  const target = toolSubject(step.mcp?.tool ?? step.toolName, step.input);

  return {
    key: step.toolCallId,
    name: step.toolName,
    text: activityCaption(step.toolName, step.mcp, target, step.status === 'done'),
    status: step.status === 'running' ? 'running' : failed ? 'failed' : 'done',
    ...(failed ? { note: failed, ...(step.error ? { detail: step.error } : {}) } : {}),
    ...(prompt ? { imagePrompt: prompt } : {}),
    ...(step.output !== undefined
      ? { output: { text: step.output, truncated: Boolean(step.outputTruncated) } }
      : {}),
    ...(step.diff ? { diff: step.diff } : {}),
    ...(step.brief ? { brief: true } : {}),
    ...(run ? { run } : {}),
  };
}

/** The tools of a turn as the Thought Line's trace; `run`, the turn, for reading one whole. */
export const traceOf = (steps: ToolStep[], run?: string): ThoughtStep[] =>
  steps.map((step) => thoughtOf(step, run));
