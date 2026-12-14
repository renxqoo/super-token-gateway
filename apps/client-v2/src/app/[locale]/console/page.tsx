import { ConsoleAuthBoundary } from './console-auth-boundary';
import { readNextAuthSnapshot } from '../../../modules/auth/server';
import { CoreApiConnection } from '../../../modules/console/keys';
import { readPublicApiOrigin } from '../../../modules/console/keys/server';
import { CoreAnalyticsPage } from '../../../modules/console/analytics';
import { defaultAnalyticsQuery, readAnalytics } from '../../../modules/console/analytics/server';
import { readWallet } from '../../../modules/console/billing/server';
import { WalletOverview } from '../../../modules/console/billing';
import { runConsoleQuery, type ConsoleOwner } from '../../../modules/console/service/server';
import { preferredTeamWorkspace, readTeam } from '../../../modules/console/teams/server';
import { getTeamConsoleHref } from '../../../modules/console/routes';
import { redirect } from '../../../lib/navigation';

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ workspace?: string | string[] }>;
}) {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const owner = { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer };
  const query = await searchParams;
  if (query.workspace !== 'personal') {
    const teamId = await readDefaultTeamId(owner);
    if (teamId) {
      const { locale } = await params;
      redirect({ href: getTeamConsoleHref(teamId), locale });
    }
  }
  const [initial, wallet] = await Promise.all([
    readAnalytics(owner, defaultAnalyticsQuery()),
    readWallet(owner),
  ]);
  return (
    <ConsoleAuthBoundary key={crypto.randomUUID()} ownerId={owner.id} ownerIssuer={owner.issuer}>
      <div className="min-w-0 space-y-5">
        <CoreAnalyticsPage
          key={crypto.randomUUID()}
          page="dashboard"
          initial={initial}
          walletCard={<WalletOverview key="wallet" initial={wallet} />}
        />
        <CoreApiConnection origin={readPublicApiOrigin()} resources />
      </div>
    </ConsoleAuthBoundary>
  );
}

async function readDefaultTeamId(owner: ConsoleOwner) {
  const result = await runConsoleQuery<string | null>(
    async (request) => {
      const capabilities = await readTeam(request, 'capabilities', {});
      if (!capabilities.ok) return capabilities;
      if (!capabilities.data.enabled || !capabilities.data.workspace_read)
        return { ok: true, data: null };

      const workspaces = await readTeam(request, 'workspaces', { page: 1 });
      if (!workspaces.ok) return workspaces;
      if (!workspaces.data.teams_available) return { ok: true, data: null };
      return {
        ok: true,
        data: preferredTeamWorkspace(workspaces.data.teams.items)?.team_id ?? null,
      };
    },
    false,
    owner,
  );
  return result.ok ? result.data : null;
}
