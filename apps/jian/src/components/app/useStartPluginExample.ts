import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { keys, messageOf } from '../../hooks/threadKeys';
import { openHome } from '../../platform/threadsApi';
import { useChatStore } from '../../stores/chatStore';

/** Opens a plugin's example in its agent after ensuring that agent's home thread exists. */
export function useStartPluginExample(gatewayUrl: string, go: (place: string) => void) {
  const client = useQueryClient();

  return async (agentId: string, prompt: string) => {
    try {
      const home = await client.fetchQuery({
        queryKey: keys.home(gatewayUrl, agentId),
        queryFn: () => openHome(gatewayUrl, agentId),
        staleTime: Number.POSITIVE_INFINITY,
      });
      useChatStore.getState().setDraft(home.id, prompt);
      go(agentId);
    } catch (error) {
      toast.error(messageOf(error));
    }
  };
}
