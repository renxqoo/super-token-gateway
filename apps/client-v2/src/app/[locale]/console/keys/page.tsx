import { ConsoleAuthBoundary } from '../console-auth-boundary';
import { readNextAuthSnapshot } from '../../../../modules/auth/server';
import type { Metadata } from 'next';
import { CoreKeysPage } from '../../../../modules/console/keys';
import { readPublicApiOrigin, readKeys } from '../../../../modules/console/keys/server';
import { createKey, revokeKey, setKeyEnabled, updateKey } from '../../../_actions/console';

export const metadata: Metadata = { title: 'API keys' };
export default async function Page({
  searchParams,
}: {
  searchParams?: Promise<{ create?: string | string[] }>;
} = {}) {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const owner = { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer };
  const [initial, query] = await Promise.all([readKeys(owner), searchParams]);
  return (
    <ConsoleAuthBoundary key={crypto.randomUUID()} ownerId={owner.id} ownerIssuer={owner.issuer}>
      <CoreKeysPage
        key={crypto.randomUUID()}
        initial={initial}
        initialCreateOpen={query?.create === '1'}
        apiOrigin={readPublicApiOrigin()}
        actions={{
          create: createKey.bind(null, owner),
          update: updateKey.bind(null, owner),
          revoke: revokeKey.bind(null, owner),
          setEnabled: setKeyEnabled.bind(null, owner),
        }}
      />
    </ConsoleAuthBoundary>
  );
}
