import { ConsoleAuthBoundary } from '../../console-auth-boundary';
import { readNextAuthSnapshot } from '../../../../../modules/auth/server';
import { LedgerPage } from '../../../../../modules/console/billing';
import { readLedger } from '../../../../../modules/console/billing/server';

export default async function Page() {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const owner = { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer };
  return (
    <ConsoleAuthBoundary key={crypto.randomUUID()} ownerId={owner.id} ownerIssuer={owner.issuer}>
      <LedgerPage initial={await readLedger(owner, { page: 1, size: 20 })} />
    </ConsoleAuthBoundary>
  );
}
