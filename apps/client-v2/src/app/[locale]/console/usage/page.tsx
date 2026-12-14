import { ConsoleAuthBoundary } from '../console-auth-boundary';
import { readNextAuthSnapshot } from '../../../../modules/auth/server';
import { CoreAnalyticsPage } from '../../../../modules/console/analytics';
import {
  defaultAnalyticsQuery,
  canFilterDashboardModel,
  readAnalytics,
  validateAnalyticsQuery,
} from '../../../../modules/console/analytics/server';

function parseModelParam(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && canFilterDashboardModel(value) ? value : undefined;
}

export default async function Page({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
} = {}) {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const owner = { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer };
  const resolved = searchParams ? await searchParams : undefined;
  const initialModel = parseModelParam(resolved?.model);
  const baseQuery = defaultAnalyticsQuery();
  const requested = validateAnalyticsQuery({
    ...baseQuery,
    from: resolved?.from,
    to: resolved?.to,
    model: initialModel,
  });
  const query = requested.ok ? requested.data : { ...baseQuery, model: initialModel };
  const initial = await readAnalytics(owner, query);
  return (
    <ConsoleAuthBoundary key={crypto.randomUUID()} ownerId={owner.id} ownerIssuer={owner.issuer}>
      <CoreAnalyticsPage
        key={crypto.randomUUID()}
        page="usage"
        initial={initial}
        initialModel={initialModel}
        customRange={requested.ok}
      />
    </ConsoleAuthBoundary>
  );
}
