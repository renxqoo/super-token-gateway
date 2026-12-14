import { CancelledError, type Query, type QueryClient } from '@tanstack/react-query';
import type { QueryReadError } from '../../../lib/query';
import { isRecord } from '../../../lib/validation';

type OrderReadQuery = Pick<Query, 'state' | 'promise' | 'cancel'>;

interface Lifetime {
  deadline: number;
  stopped: boolean;
}
interface Polling {
  lifetime: Lifetime;
  dueAt: number;
  failures: number;
  errors: number;
  successes: number;
  automatic: boolean;
}
interface HistoryFamily {
  epoch: number;
  lifetime: Lifetime;
  members: WeakSet<object>;
}
const cycles = new WeakMap<object, Polling>();
const readPermits = new WeakMap<object, object>();
const histories = new WeakMap<QueryClient, HistoryFamily>();

export function historyPollingInterval<T>(
  {
    client,
    epoch,
    familyKey,
  }: { client: QueryClient; epoch: number; familyKey: readonly unknown[] },
  query: Query<T, QueryReadError>,
  pending: (value: unknown) => boolean,
) {
  let family = histories.get(client);
  if (family && family.epoch > epoch) return false;
  const members = client.getQueryCache().findAll({ queryKey: familyKey });
  if (!family || family.epoch !== epoch || !members.some((member) => family?.members.has(member))) {
    family = {
      epoch,
      lifetime: { deadline: Date.now() + 120000, stopped: false },
      members: new WeakSet(),
    };
    histories.set(client, family);
  }
  family.members.add(query);
  const { stopped } = family.lifetime;
  const interval = orderPollingInterval(query, pending, family.lifetime);
  if (!stopped && family.lifetime.stopped)
    void client.invalidateQueries({ queryKey: familyKey, refetchType: 'none' });
  return interval;
}

export function orderPollingInterval<T>(
  query: Query<T, QueryReadError>,
  pending: (value: unknown) => boolean,
  lifetime?: Lifetime,
) {
  let cycle = cycles.get(query);
  if (!cycle) {
    cycle = {
      lifetime: lifetime ?? { deadline: Date.now() + 120000, stopped: false },
      failures: 0,
      dueAt: Date.now() + 5000,
      errors: query.state.errorUpdateCount,
      successes: query.state.dataUpdateCount,
      automatic: false,
    };
    cycles.set(query, cycle);
  }
  if (cycle.successes !== query.state.dataUpdateCount) {
    cycle.failures = 0;
    cycle.successes = query.state.dataUpdateCount;
    cycle.dueAt = Date.now() + 5000;
  }
  if (cycle.errors !== query.state.errorUpdateCount) {
    cycle.failures++;
    cycle.errors = query.state.errorUpdateCount;
    cycle.dueAt = Date.now() + Math.min(30000, 5000 * 2 ** Math.min(cycle.failures, 3));
  }
  const { data, error } = query.state;
  const value = isRecord(data) ? data.data : undefined;
  const canPoll = error
    ? ['network', 'timeout', 'invalid-response', 'rate-limited'].includes(error.kind)
    : value === undefined || pending(value);
  if (!error && value !== undefined && !canPoll) cycle.lifetime.stopped = true;
  const now = Date.now();
  const nextAt = Math.max(now + 1, cycle.dueAt);
  cycle.automatic = canPoll && !cycle.lifetime.stopped && nextAt < cycle.lifetime.deadline;
  return !cycle.automatic || query.state.fetchStatus === 'fetching' ? false : nextAt - now;
}

export function hasOrderPolling(query: object | undefined) {
  const cycle = query && cycles.get(query);
  return !!cycle && cycle.automatic && Date.now() < cycle.lifetime.deadline;
}

export function permitOrderRead(query: OrderReadQuery | undefined) {
  if (!query || query.state.fetchStatus === 'fetching') return;
  const resource = query;
  const permit = {};
  readPermits.set(resource, permit);
  queueMicrotask(() => {
    if (readPermits.get(resource) !== permit) return;
    function clear() {
      if (readPermits.get(resource) === permit) readPermits.delete(resource);
    }
    if (resource.promise) void resource.promise.then(clear, clear);
    else clear();
  });
}

export function guardOrderRead(query: OrderReadQuery | undefined) {
  if (
    !query ||
    readPermits.delete(query) ||
    (query.state.data === undefined &&
      query.state.dataUpdateCount === 0 &&
      query.state.errorUpdateCount === 0)
  )
    return;
  const cycle = cycles.get(query);
  if (!cycle || (!cycle.lifetime.stopped && Date.now() < cycle.lifetime.deadline)) return;
  void query.cancel({ revert: true });
  throw new CancelledError({ revert: true });
}
