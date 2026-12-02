import { useQuery } from '@tanstack/react-query';
import { computerAllowed } from '../platform/desktop';

/** What the system lets agents do on this screen. Asked again whenever the window comes back. */
export const useComputerAllowed = () =>
  useQuery({
    queryKey: ['desktop', 'computer'],
    queryFn: computerAllowed,
    refetchOnWindowFocus: 'always',
  }).data;
