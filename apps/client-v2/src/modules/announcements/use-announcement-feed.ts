'use client';
import { fetchPageApi } from '../../lib/page-language';

import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryGcTime, QueryReadError, runQueryRead, usePublicQueryClient } from '../../lib/query';
import type { AnnouncementSnapshot } from './announcement-contract';
import { parseAnnouncementFeed } from './announcement-feed';
import { subscribeAnnouncementClock } from './announcement-feed-lifecycle';

export function useAnnouncementFeed(
  initial: AnnouncementSnapshot,
  locale: string,
  closed: boolean,
) {
  const client = usePublicQueryClient();
  const [now, setNow] = useState(initial.now);
  const result = useQuery(
    {
      queryKey: ['public', 'announcements', locale],
      initialData: initial,
      initialDataUpdatedAt: initial.now,
      enabled: !closed,
      staleTime: 0,
      gcTime: queryGcTime(0),
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      queryFn: ({ signal }) => readAnnouncementFeed(locale, signal),
    },
    client,
  );
  const feed = result.isError ? null : result.data.feed;
  const currentTime = Math.max(now, result.data.now);
  const { refetch } = result;
  useEffect(() => {
    if (closed) {
      void client.cancelQueries({ queryKey: ['public', 'announcements', locale], exact: true });
      return () => {};
    }
    return subscribeAnnouncementClock(feed, setNow, () => {
      void refetch();
    });
  }, [feed, closed, refetch, client, locale]);
  return (
    feed?.announcements.filter(
      (item) => item.endsAt === null || Date.parse(item.endsAt) > currentTime,
    ) ?? []
  );
}

function readAnnouncementFeed(locale: string, signal: AbortSignal) {
  return runQueryRead(
    async (readSignal) => {
      for (let attempt = 0; ; attempt++) {
        const response = await fetchPageApi(
          `/api/announcements?locale=${encodeURIComponent(locale)}`,
          {
            signal: readSignal,
            cache: 'no-store',
          },
          locale,
        );
        if (!response.ok)
          throw new QueryReadError({ kind: 'business', httpStatus: response.status });
        let feed;
        try {
          feed = parseAnnouncementFeed(await response.json());
        } catch {
          throw new QueryReadError({ kind: 'invalid-response' });
        }
        if (
          attempt === 0 &&
          feed.nextChangeAt !== null &&
          Date.parse(feed.nextChangeAt) <= Date.now()
        )
          continue;
        return { feed, now: Date.now() };
      }
    },
    { signal, budgetMs: 15000, retry: false },
  );
}
