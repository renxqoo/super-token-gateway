import { connection } from 'next/server';
import { TeamOverviewPage } from '../../../../../modules/console/teams';
import { readTeamOperation, submitTeamOperation } from '../../../../_actions/teams';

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
  return (
    <TeamOverviewPage
      teamId={teamId}
      now={currentTimestamp()}
      actions={{ read: readTeamOperation, submit: submitTeamOperation }}
    />
  );
}
