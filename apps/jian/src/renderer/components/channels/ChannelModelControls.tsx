import { useQuery } from '@tanstack/react-query';
import type { useConversationControl } from '../../hooks/chat/useConversationControl';
import { availableEfforts, type Effort } from '../../lib/chat/effort';
import { type ConversationModel, useConversationModels } from '../../queries/chat-models';
import { agentDefaultsQuery } from '../../queries/gateway-defaults';
import { ComposerControls } from '../chat/ComposerControls';

export function ChannelModelControls({
  gatewayId,
  agentId,
  control,
}: {
  gatewayId: string;
  agentId: string;
  control: ReturnType<typeof useConversationControl>;
}) {
  const catalog = useConversationModels(gatewayId);
  const defaults = useQuery(agentDefaultsQuery(gatewayId, agentId));
  const choice = control.data?.channelModel;
  const selected = choice ?? defaults.data?.effective.conversationModel;
  const model = catalog.data.find(
    (item) => item.accountId === selected?.accountId && item.modelId === selected.modelId,
  );
  const efforts = availableEfforts(model?.reasoningEfforts);
  const reasoningEffort = efforts.find((value) => value === choice?.reasoningEffort) ?? efforts[0];
  const fast = Boolean(model?.fast && choice?.fast);
  const disabled = !control.canUpdate || control.pending || Boolean(control.data?.runId);
  function save(next: ConversationModel | undefined, effort?: Effort, fastMode = false) {
    if (!next || disabled) return;
    const { provider, modelId, accountId } = next;
    void control.update({
      action: 'channel-model',
      model: {
        provider,
        modelId,
        accountId,
        reasoningEffort: effort ?? availableEfforts(next.reasoningEfforts)[0],
        fast: next.fast ? fastMode : undefined,
      },
    });
  }
  return (
    <div className="channel-model-controls flex min-w-0 items-center gap-1">
      <ComposerControls
        side="bottom"
        protection={control.protection}
        protectionDisabled={disabled}
        onProtection={(mode) => void control.update({ action: 'protection', mode })}
        models={catalog.data}
        model={model}
        findingModels={catalog.isPending || (!choice && defaults.isPending)}
        modelDisabled={disabled}
        selectModel={(key) => save(catalog.data.find((item) => item.key === key))}
        contextTokens={undefined}
        efforts={efforts}
        reasoningEffort={reasoningEffort}
        selectEffort={(level) =>
          save(
            model,
            efforts.find((value) => value === level),
            fast,
          )
        }
        fast={fast}
        setFast={(value) => save(model, reasoningEffort, value)}
      />
    </div>
  );
}
