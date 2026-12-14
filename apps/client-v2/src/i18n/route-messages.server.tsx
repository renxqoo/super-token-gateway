import 'server-only';
import type { ReactNode } from 'react';
import { getPageInterface } from './service/page-interface.server';
import { selectClientMessages, type ClientMessageScope } from './client-message-scope';
import { ContentEmpty } from '../components/content/content-empty';
import { hasMessageNamespace } from './message-contract';
import { ScopedMessagesProvider } from './scoped-messages-provider';

export async function RouteMessages({
  scope,
  children,
  params,
}: {
  scope: Exclude<ClientMessageScope, 'root'>;
  children: ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const publication = await getPageInterface(locale);
  if (scope === 'console' && !hasMessageNamespace(publication.messages, 'consolePage'))
    return <ContentEmpty page />;
  const scoped = selectClientMessages(publication.messages, scope);
  return <ScopedMessagesProvider messages={scoped}>{children}</ScopedMessagesProvider>;
}
