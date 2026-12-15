import { connection } from 'next/server';
import { TeamWorkspaces } from '../../../../modules/console/teams';
import {
  createEnterpriseApplicationAction,
  listEnterpriseApplicationsAction,
  readTeamOperation,
  submitTeamOperation,
} from '../../../_actions/teams';

export default async function Page() {
  await connection();
  return (
    <TeamWorkspaces
      now={currentTimestamp()}
      actions={{ read: readTeamOperation, submit: submitTeamOperation }}
      enterpriseActions={{
        list: listEnterpriseApplicationsAction,
        create: createEnterpriseApplicationAction,
      }}
    />
  );
}

function currentTimestamp() {
  return Math.floor(Date.now() / 1000);
}
