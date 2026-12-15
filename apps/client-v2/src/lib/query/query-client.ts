import { environmentManager, QueryClient } from '@tanstack/react-query';

export function queryGcTime(browserMs: number) {
  return environmentManager.isServer() ? Infinity : browserMs;
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        networkMode: 'online',
      },
      mutations: { retry: false, networkMode: 'always', gcTime: 0 },
    },
  });
}

export function disposeQueryClient(client: QueryClient) {
  const queries = client.getQueryCache().getAll();
  const cancelled = client.cancelQueries();
  client.clear();
  void cancelled.then(() => queries.forEach((query) => query.destroy()));
}
