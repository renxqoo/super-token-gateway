import 'server-only';
import type { Metadata } from 'next';
import { getInterfaceMessages } from '../../../../i18n/server';
import { publishedMessageOrKey } from '../../../../i18n/message-fallback';
import { readAvailableContent } from '../../../../lib/content/server';
import { readNextAuthSnapshot } from '../../../../modules/auth/server';
import { ConsoleAuthBoundary } from '../console-auth-boundary';
import {
  SupportListPage,
  SupportDetailPage,
  SupportNewPage,
  type SupportMode,
  type SupportQuery,
  type SupportReference,
  type SupportActions,
} from '../../../../modules/console/support';
import {
  createSupportTicket,
  replySupportTicket,
  changeSupportStatus,
  deleteSupportUpload,
} from '../../../_actions/support';
import {
  readSupportBootstrap,
  readSupportList,
  readSupportDetail,
} from '../../../../modules/console/support/server';

export async function supportPageMetadata(
  locale: string,
  key: 'title' | 'newTicket' | 'manageTickets',
): Promise<Metadata> {
  const messages = await readAvailableContent(getInterfaceMessages(locale));
  const title = messages ? publishedMessageOrKey(messages, `support.${key}`) : undefined;
  return {
    ...(title && title !== `support.${key}` ? { title } : {}),
    robots: { index: false, follow: false },
  };
}

export async function SupportRoute({
  mode = 'user',
  id,
  create = false,
  initialContext,
  initialQuery,
}: {
  mode?: SupportMode;
  id?: string;
  create?: boolean;
  initialContext?: SupportReference;
  initialQuery?: SupportQuery;
}) {
  const snapshot = await readNextAuthSnapshot();
  if (snapshot.status !== 'authenticated')
    return <ConsoleAuthBoundary recoveryKey={crypto.randomUUID()} />;
  const owner = { id: snapshot.session.user.id, issuer: snapshot.session.user.issuer };
  const bootstrap = await readSupportBootstrap(owner);
  const actions: SupportActions = {
    create: createSupportTicket.bind(null, owner),
    reply: replySupportTicket.bind(null, { owner, mode }),
    status: changeSupportStatus.bind(null, { owner, mode }),
    removeUpload: deleteSupportUpload.bind(null, owner),
  };
  const available =
    bootstrap.result.ok &&
    bootstrap.result.data.capabilities.enabled &&
    (mode === 'user' || bootstrap.result.data.canManage);
  let content;
  if (create)
    content = (
      <SupportNewPage
        bootstrap={bootstrap}
        actions={actions}
        initialContext={initialContext}
        initialQuery={initialQuery}
      />
    );
  else if (id) {
    const initial = available ? await readSupportDetail(owner, mode, { id }) : undefined;
    content = (
      <SupportDetailPage
        initialQuery={initialQuery}
        bootstrap={bootstrap}
        initial={initial}
        actions={actions}
        id={id}
        mode={mode}
      />
    );
  } else {
    const query = initialQuery ?? { page: 1, size: 20 };
    const initial = available ? await readSupportList(owner, mode, query) : undefined;
    content = (
      <SupportListPage
        bootstrap={bootstrap}
        initial={initial}
        initialQuery={query}
        mode={mode}
        actions={actions}
      />
    );
  }
  return (
    <ConsoleAuthBoundary ownerId={owner.id} ownerIssuer={owner.issuer}>
      {content}
    </ConsoleAuthBoundary>
  );
}
