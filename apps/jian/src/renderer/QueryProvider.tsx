import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { GatewayHttpError } from './api/errors';

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: 0,
        refetchOnWindowFocus: false,
        networkMode: 'always',
        staleTime: 15_000,
        retry: (failures, error) =>
          failures < 1 && (!(error instanceof GatewayHttpError) || error.status >= 500),
      },
      mutations: {
        gcTime: 0,
        networkMode: 'always',
        retry: false,
      },
    },
  });
}

export function QueryProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
