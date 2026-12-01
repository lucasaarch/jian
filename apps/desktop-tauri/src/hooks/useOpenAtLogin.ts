import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { openAtLogin, opensAtLogin } from '../platform/desktop';
import { messageOf } from './threadKeys';

const queryKey = ['desktop', 'open-at-login'];

/** Whether the system opens the app when the person signs in, and the say in it. */
export function useOpenAtLogin() {
  const client = useQueryClient();
  const { data } = useQuery({ queryKey, queryFn: opensAtLogin });
  const save = useMutation({
    mutationFn: openAtLogin,
    onSuccess: (_, open) => client.setQueryData(queryKey, open),
    onError: (error) => {
      toast.error(messageOf(error));
    },
  });

  return { open: save.isPending ? save.variables : data, set: save.mutate };
}
