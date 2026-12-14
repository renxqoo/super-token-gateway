import { connection } from 'next/server';
import { TeamMembersPage } from '../../../../../../modules/console/teams';
import { readTeamOperation, submitTeamOperation } from '../../../../../_actions/teams';

export default async function Page({
  params,
}: {
  params: Promise<{ locale: string; teamId: string }>;
}) {
  await connection();
  const { teamId } = await params;
  return (
    <TeamMembersPage
      teamId={teamId}
      actions={{ read: readTeamOperation, submit: submitTeamOperation }}
    />
  );
}
