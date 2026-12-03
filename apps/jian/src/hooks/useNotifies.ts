import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { notifies, setNotifies } from '../platform/desktop';
import { messageOf } from './threadKeys';

const queryKey = ['desktop', 'notifies'];

/** Whether the system tells what agents leave, and the say in it. */
export function useNotifies() {
  const client = useQueryClient();
  const { data } = useQuery({ queryKey, queryFn: notifies });
  const save = useMutation({
    mutationFn: setNotifies,
    onError: (error) => {
      toast.error(messageOf(error));
    },
    // The system may say otherwise.
    onSettled: () => client.invalidateQueries({ queryKey }),
  });

  return { on: save.isPending ? save.variables : data, set: save.mutate };
}
