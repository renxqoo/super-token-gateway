'use client';

import { useState, type MouseEvent } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  supportHref,
  supportSearch,
  type SupportMode,
  type SupportQuery,
  type SupportReference,
} from './support-contract';
import { supportId } from './support-input';
import { parseSupportPageSearchParams } from './support-query-contract';

export type SupportView =
  | { screen: 'list' }
  | { screen: 'new'; context?: SupportReference }
  | { screen: 'detail'; id: string };

function readLocation(
  mode: SupportMode,
  initial: SupportView,
  { pathname, search }: { pathname: string; search: string },
) {
  const path = pathname.split(supportHref(mode)).at(1);
  const params = new URLSearchParams(search);
  if (path === undefined) return null;
  const query = parseSupportPageSearchParams(Object.fromEntries(params), mode);
  const id = path.slice(1);
  let view: SupportView;
  if (!id) view = { screen: 'list' };
  else if (id === 'new' && mode === 'user') {
    const hint = initial.screen === 'new' ? initial.context : undefined;
    const key = hint?.type === 'task' ? 'taskId' : 'requestId';
    view = {
      screen: 'new',
      context: params.get(key)?.trim() === hint?.id ? hint : undefined,
    };
  } else if (supportId.safeParse(id).success) view = { screen: 'detail', id };
  else return null;
  return { view, query };
}

export function useSupportNavigation(
  mode: SupportMode,
  initial: SupportView,
  initialQuery: SupportQuery,
) {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? '';
  const route = `${pathname}?${search}`;
  const [location, setLocation] = useState({ view: initial, query: initialQuery, route });
  if (location.route !== route) {
    const target = readLocation(mode, initial, { pathname, search });
    setLocation({ ...(target ?? location), route });
  }
  const { view, query } = location;

  function navigate(event: MouseEvent<HTMLAnchorElement>, target: SupportView) {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      event.button !== 0
    )
      return;
    event.preventDefault();
    window.history.pushState(null, '', event.currentTarget.href);
    setLocation({ view: target, query, route });
  }

  function filter(next: SupportQuery) {
    const url = new URL(window.location.href);
    url.search = supportSearch(mode, next);
    url.hash = '';
    window.history.replaceState(null, '', url.href);
    setLocation({ view, query: next, route });
  }

  function openCreated(id: string) {
    const path = window.location.pathname;
    const start = path.lastIndexOf(supportHref());
    const prefix = start < 0 ? '' : path.slice(0, start);
    window.history.replaceState(null, '', prefix + supportHref('user', id));
    setLocation({ route, view: { screen: 'detail', id }, query: { page: 1, size: query.size } });
  }

  return { view, query, navigate, filter, openCreated };
}
export type SupportNavigation = ReturnType<typeof useSupportNavigation>;
