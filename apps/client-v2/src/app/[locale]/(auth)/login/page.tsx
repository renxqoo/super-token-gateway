import {
  beginGitHubLoginPasskeyAction,
  registerAuthAction,
  startGitHubLoginAction,
  verifyGitHubLoginAction,
} from '../../../_actions/auth';
import { privateAuthMetadata } from '../../../_seo/public-page';
import {
  readAuthShowcaseRates,
  readNextAuthStatus,
  readNextGitHubLoginChallenge,
} from '../../../../modules/auth/server';
import { AuthScreen } from '../../../../modules/auth/screen/auth-screen';

export async function generateMetadata() {
  return privateAuthMetadata('login');
}

export default async function LoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ github?: string | string[] }>;
}) {
  const [{ locale }, initial, githubVerification] = await Promise.all([
    params,
    readNextAuthStatus(),
    searchParams.then(({ github }) =>
      github === 'verify' ? readNextGitHubLoginChallenge() : undefined,
    ),
  ]);
  const showcaseRates = await readAuthShowcaseRates(locale);
  return (
    <AuthScreen
      actions={{ registerAuthAction }}
      startGitHub={startGitHubLoginAction}
      githubVerification={
        githubVerification && {
          actions: { beginPasskey: beginGitHubLoginPasskeyAction, verify: verifyGitHubLoginAction },
          methods: githubVerification,
        }
      }
      mode="login"
      showcaseRates={showcaseRates}
      siteStatus={initial.result}
      siteStatusUpdatedAt={initial.dataUpdatedAt}
    />
  );
}
