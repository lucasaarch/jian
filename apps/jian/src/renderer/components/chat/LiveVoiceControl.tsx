import { LiveVoiceButton } from '@jian/ui/live-voice-button';
import { useQuery } from '@tanstack/react-query';
import type { LiveVoiceStart } from '../../api/live-voice';
import { availableLiveAccounts, liveProviderLabels } from '../../lib/live-voice/options';
import { agentDefaultsQuery } from '../../queries/gateway-defaults';
import { providersQuery } from '../../queries/providers';

export function LiveVoiceControl({
  gatewayId,
  agentId,
  active,
  blocked,
  disabled,
  onStart,
  onShowControls,
}: {
  gatewayId: string;
  agentId: string;
  active: boolean;
  blocked: boolean;
  disabled: boolean;
  onStart: (
    selection: Pick<LiveVoiceStart, 'provider' | 'accountId' | 'voiceId' | 'language'>,
  ) => void;
  onShowControls: () => void;
}) {
  const defaults = useQuery(agentDefaultsQuery(gatewayId, agentId));
  const { data: accounts, isError } = useQuery(providersQuery(gatewayId));
  const available = availableLiveAccounts(accounts);
  const choices = available.map(({ id, provider, label }) => ({
    id,
    label: liveProviderLabels[provider],
    detail: label,
    start: () => onStart({ provider, accountId: id }),
  }));
  const selection = defaults.data?.effective.liveVoice;
  const off = Boolean(selection && 'disabled' in selection);
  const saved = selection && 'accountId' in selection ? selection : null;
  const defaultAccount =
    saved &&
    available.some(({ id, provider }) => id === saved.accountId && provider === saved.provider)
      ? saved
      : undefined;
  return (
    <LiveVoiceButton
      active={active}
      blocked={blocked}
      off={off}
      disabled={disabled || defaults.isPending}
      accounts={choices}
      unavailableText={
        accounts
          ? 'Connect a voice provider in Settings'
          : isError
            ? 'Could not load provider accounts'
            : 'Loading provider accounts…'
      }
      onStartDefault={defaultAccount ? () => onStart(defaultAccount) : undefined}
      onShowControls={onShowControls}
    />
  );
}
