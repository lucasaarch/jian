import type { QueryFunction, QueryPersister } from '@tanstack/react-query';

export function diskBackedQuery<T>(read: (signal: AbortSignal, mode?: 'disk') => Promise<T>) {
  const queryFn: QueryFunction<T> = ({ signal }) => read(signal);
  const persister: QueryPersister<T> = async (fetch, context, query) => {
    if (query.state.data === undefined && !query.state.isInvalidated) {
      try {
        const saved = await read(context.signal, 'disk');
        context.signal.throwIfAborted();

        // Let React Query publish the restored value before revalidating an observed query.
        setTimeout(() => {
          if (
            query.getObserversCount() &&
            query.state.fetchStatus === 'idle' &&
            query.state.data === saved
          ) {
            void query.fetch().catch(() => {});
          }
        }, 0);
        return saved;
      } catch {
        context.signal.throwIfAborted();
      }
    }
    return fetch(context);
  };

  return { queryFn, persister, gcTime: 0 };
}
