import { registerAuthAction, startGitHubLoginAction } from '../../../_actions/auth';
import { privateAuthMetadata } from '../../../_seo/public-page';
import { readNextAuthStatus } from '../../../../modules/auth/server';
import { AuthScreen } from '../../../../modules/auth/screen/auth-screen';

export async function generateMetadata() {
  return privateAuthMetadata('register');
}

export default async function RegisterPage() {
  const initial = await readNextAuthStatus();
  return (
    <AuthScreen
      actions={{ registerAuthAction }}
      startGitHub={startGitHubLoginAction}
      mode="register"
      siteStatus={initial.result}
      siteStatusUpdatedAt={initial.dataUpdatedAt}
    />
  );
}
