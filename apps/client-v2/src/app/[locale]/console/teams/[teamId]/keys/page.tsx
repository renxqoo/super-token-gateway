import { connection } from 'next/server';
import { readPublicApiOrigin } from '../../../../../../modules/console/keys/server';
import { TeamKeysPage } from '../../../../../../modules/console/teams';
import { readTeamOperation, submitTeamOperation } from '../../../../../_actions/teams';

export default async function Page({
  params,
}: {
  params: Promise<{ locale: string; teamId: string }>;
}) {
  await connection();
  const { teamId } = await params;
  return (
    <TeamKeysPage
      teamId={teamId}
      apiOrigin={readPublicApiOrigin()}
      actions={{ read: readTeamOperation, submit: submitTeamOperation }}
    />
  );
}
