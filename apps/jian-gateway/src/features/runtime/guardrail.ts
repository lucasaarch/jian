/**
 * Auto evaluates the proposed effect against user messages on a separate model
 * request with no tools. Retrieved pages and tool outputs may identify the target,
 * but cannot grant authorization. Provider failure leaves the action rejected.
 */
import { streamInference } from '#gateway/features/inference/runner.js';
import type { InferenceInput, InferenceMessage } from '#gateway/features/inference/types.js';
import { authorizeFromModel } from './guardrail-decision.js';
import { toolAuthorizationInstructions } from './guardrail-policy.js';

type Model = Pick<
  InferenceInput,
  'tenantId' | 'provider' | 'accountId' | 'modelId' | 'abortSignal'
>;
export async function authorizeTool(
  model: Model,
  history: InferenceMessage[],
  tool: { name: string; input: unknown; description: string },
  observations: unknown[],
  reference: string | null,
) {
  const requests = history
    .filter(({ role }) => role === 'user')
    .slice(-12)
    .map(({ content }) =>
      typeof content === 'string'
        ? content.slice(0, 4000)
        : content
            .filter((part) => part.type === 'text')
            .map(({ text }) => text.slice(0, 2000))
            .join('\n'),
    );

  return authorizeFromModel(
    streamInference,
    {
      ...model,
      abortSignal: AbortSignal.any([
        AbortSignal.timeout(15_000),
        ...(model.abortSignal ? [model.abortSignal] : []),
      ]),
      maxRetries: 0,
      maxOutputTokens: 512,
      messages: [
        { role: 'system', content: toolAuthorizationInstructions },
        {
          role: 'user',
          content: JSON.stringify({
            requests,
            proposedAction: tool,
            observations: JSON.stringify(observations).slice(-12_000),
            ...(reference ? { referenceContext: reference } : {}),
          }),
        },
      ],
    },
    model.abortSignal,
  );
}
