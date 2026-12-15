import {
  hasNextGitHubPasswordProof,
  readNextAccountProfile,
  readNextActiveSessions,
  readNextAuthSnapshot,
  readNextAuthStatus,
} from '../../../../modules/auth/server';
import { AccountProfilePage } from '../../../../modules/console/account';
import {
  beginGitHubBindPasskeyAction,
  beginPasswordPasskeyAction,
  changePasswordAction,
  revokeSessionAction,
  setGitHubPasswordAction,
  startGitHubAccountAction,
  startOAuthBindAction,
  unbindOAuthAction,
  updateProfileAction,
} from '../../../_actions/auth';
import { ConsoleAuthBoundary } from '../console-auth-boundary';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ github?: string | string[] }>;
}) {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const { id, issuer } = snapshot.session.user;
  const owner = { id, issuer };
  const [status, query] = await Promise.all([readNextAuthStatus(), searchParams]);
  const available = status.result.ok && status.result.data.githubLoginEnabled === true;
  const stage = typeof query.github === 'string' ? query.github : undefined;
  const [profile, sessionsResult, hasPasswordProof] = await Promise.all([
    readNextAccountProfile(available),
    readNextActiveSessions(),
    available && stage === 'verified' ? hasNextGitHubPasswordProof() : false,
  ]);
  return (
    <ConsoleAuthBoundary ownerId={id} ownerIssuer={issuer}>
      <AccountProfilePage
        result={profile}
        sessions={sessionsResult.ok ? sessionsResult.data : []}
        extras={{
          updateDisplayName: updateProfileAction.bind(null, owner),
          startOAuthBind: startOAuthBindAction.bind(null, owner),
          unbindOAuth: unbindOAuthAction.bind(null, owner),
          revokeSession: revokeSessionAction.bind(null, owner),
          setPassword: setGitHubPasswordAction.bind(null, owner),
        }}
        github={
          available
            ? {
                stage,
                hasPasswordProof,
                actions: {
                  start: startGitHubAccountAction.bind(null, owner),
                  beginPasskey: beginGitHubBindPasskeyAction.bind(null, owner),
                  setPassword: setGitHubPasswordAction.bind(null, owner),
                },
              }
            : undefined
        }
        actions={{
          beginPasskey: beginPasswordPasskeyAction.bind(null, owner),
          changePassword: changePasswordAction.bind(null, owner),
        }}
      />
    </ConsoleAuthBoundary>
  );
}
