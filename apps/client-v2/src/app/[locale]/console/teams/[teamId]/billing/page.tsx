import { connection } from 'next/server';
import { TeamBillingPage } from '../../../../../../modules/console/teams';

function currentTimestamp() {
  return Math.floor(Date.now() / 1000);
}

export default async function Page({
  params,
}: {
  params: Promise<{ locale: string; teamId: string }>;
}) {
  await connection();
  const { teamId } = await params;
  return <TeamBillingPage teamId={teamId} now={currentTimestamp()} />;
}
