import { type ListSpeechVoicesData, listSpeechVoices } from '@jian/protocol';
import { queryOptions, skipToken } from '@tanstack/react-query';
import { gatewayRequest, readJson } from '../api/client';
import { gatewayKey } from './gateway';

export function speechVoicesQuery(gatewayId: string, account?: ListSpeechVoicesData['query']) {
  return queryOptions({
    queryKey: [...gatewayKey(gatewayId), 'speech-voices', account?.provider, account?.accountId],
    queryFn: account
      ? ({ signal }) =>
          readJson(listSpeechVoices({ ...gatewayRequest(gatewayId, signal), query: account }))
      : skipToken,
    staleTime: 5 * 60_000,
    retry: false,
  });
}
