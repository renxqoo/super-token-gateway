import { renderToString } from 'react-dom/server';
import { afterEach, expect, test, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import {
  AccountQueryProvider,
  PublicQueryProvider,
  useAccountQueryScope,
  usePublicQueryClient,
  type AccountQuerySource,
} from '../../../../lib/query';
import { useWalletQuery } from '../../../console/billing/query';
import { useCatalogPages } from '../use-catalog-pages';

const clients = new Set<QueryClient>();

afterEach(() => {
  clients.forEach((client) => client.clear());
  clients.clear();
  vi.useRealTimers();
});

test('completed SSR requests retain no GC timers from real catalog and wallet queries', () => {
  vi.useFakeTimers();
  const fetcher = vi.spyOn(globalThis, 'fetch');
  const owner = { id: '42', issuer: 'https://core.example' };
  const dataUpdatedAt = Date.now();
  const requestClients: QueryClient[][] = [];
  function Request({ balanceMicro }: { balanceMicro: string }) {
    const publicClient = usePublicQueryClient();
    const { client } = useAccountQueryScope();
    clients.add(publicClient);
    clients.add(client);
    requestClients.push([publicClient, client]);
    const catalog = useCatalogPages({
      initial: {
        docs: [],
        page: 1,
        limit: 20,
        totalDocs: 0,
        totalPages: 0,
        hasNextPage: false,
        hasPrevPage: false,
      },
      dataUpdatedAt,
      pricing: { status: 'available', models: [] },
      previews: {},
      locale: 'en',
      query: {},
      enabled: false,
      sentinel: { current: null },
    });
    const wallet = useWalletQuery({
      owner,
      result: { ok: true, data: { userId: owner.id, balanceMicro } },
      dataUpdatedAt,
    });
    return <output>{`${catalog.docs.length}:${wallet.data?.balanceMicro}`}</output>;
  }
  for (const balanceMicro of ['10000', '20000']) {
    const source: AccountQuerySource = {
      getIdentity: () => ({ status: 'authenticated', owner, revision: 0 }),
      subscribe: () => () => {},
    };
    expect(
      renderToString(
        <PublicQueryProvider>
          <AccountQueryProvider source={source}>
            <Request balanceMicro={balanceMicro} />
          </AccountQueryProvider>
        </PublicQueryProvider>,
      ),
    ).toBe(`<output>0:${balanceMicro}</output>`);
  }
  expect(requestClients).toHaveLength(2);
  expect(clients.size).toBe(4);
  for (const client of clients) {
    expect(client.getQueryCache().getAll()).toHaveLength(1);
    expect(client.getQueryCache().getAll()[0].state.dataUpdatedAt).toBe(dataUpdatedAt);
  }
  expect(fetcher).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
