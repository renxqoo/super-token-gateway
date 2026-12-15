import { connection } from 'next/server';
import { TeamUsagePage } from '../../../../../../modules/console/teams';
import { parseTeamUsageLocation } from '../../../../../../modules/console/teams/server';

function currentTimestamp() {
  return Math.floor(Date.now() / 1000);
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; teamId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const { teamId } = await params;
  const initial = parseTeamUsageLocation((await searchParams) ?? {});
  return <TeamUsagePage teamId={teamId} now={currentTimestamp()} initial={initial} />;
}
