import { finishGitHubLoginAction } from '../../../_actions/auth';
import { GitHubReturn } from '../../../../modules/auth/screen/github-return';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ receipt?: string | string[] }>;
}) {
  const { receipt } = await searchParams;
  return (
    <GitHubReturn
      finish={finishGitHubLoginAction}
      receipt={typeof receipt === 'string' ? receipt : ''}
    />
  );
}
