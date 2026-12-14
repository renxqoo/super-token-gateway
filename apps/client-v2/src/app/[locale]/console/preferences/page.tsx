import { ConsoleAuthBoundary } from '../console-auth-boundary';
import { readNextAuthSnapshot } from '../../../../modules/auth/server';
import {
  readAccountPreferences,
  runConsoleQuery,
} from '../../../../modules/console/service/server';
import { PreferencesView } from './preferences-view';

export default async function Page() {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const owner = { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer };
  const initial = await runConsoleQuery((request) => readAccountPreferences(request), false, owner);
  return (
    <ConsoleAuthBoundary key={crypto.randomUUID()} ownerId={owner.id} ownerIssuer={owner.issuer}>
      <PreferencesView owner={owner} initial={initial.ok ? initial.data : null} />
    </ConsoleAuthBoundary>
  );
}
