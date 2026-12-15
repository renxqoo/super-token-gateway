'use client';

import { useTranslations } from '../../../lib/i18n';
import type { SupportActions, SupportCapabilities, SupportReference } from './support-contract';
import { supportReferenceSchema } from './support-input';
import { useInvoiceTicket } from '../index';
import { SupportComposer } from './support-composer';
import { useAccountQueryScope } from '../../../lib/query';
import { invalidateSupport, useSupportReferences } from './query';
import type { AuthError } from '../../auth';

type EnabledCapabilities = Extract<SupportCapabilities, { enabled: true }>;

function useReferenceHint(access: EnabledCapabilities, initialContext?: SupportReference) {
  const candidate = supportReferenceSchema.safeParse(initialContext).data;
  const hint = access.types.includes('generation') ? candidate : undefined;
  const matches = useSupportReferences(hint ? { type: hint.type, search: hint.id, page: 1 } : null);
  const initialReference = matches.data?.items.find(
    (item) => item.type === hint?.type && item.id === hint.id,
  );
  return { hint, initialReference };
}

function useInitialTicket(capabilities: EnabledCapabilities, initialContext?: SupportReference) {
  const t = useTranslations('support');
  const draft = useInvoiceTicket();
  const invoice = initialContext ? undefined : draft;
  const { hint, initialReference } = useReferenceHint(capabilities, initialContext);
  const analytics = useTranslations('analytics.core');
  const contextLabel = initialContext?.type === 'request' ? analytics('requestId') : t('task');
  const initialContent = initialContext ? `${contextLabel}: ${initialContext.id}\n` : undefined;
  let initialType: 'generation' | 'billing' | undefined;
  if (hint) initialType = 'generation';
  else if (invoice && capabilities.types.includes('billing')) initialType = 'billing';
  return {
    initialType,
    initialContent: initialContent ?? invoice?.content,
    initialTitle: invoice?.title,
    referenceHint: hint,
    initialReference,
  };
}
export function SupportNewForm({
  onReject,
  capabilities,
  actions,
  initialContext,
  onCreated,
}: {
  onReject: (error: AuthError) => void;
  capabilities: EnabledCapabilities;
  actions: SupportActions;
  initialContext?: SupportReference;
  onCreated: (id: string) => void;
}) {
  const scope = useAccountQueryScope();
  const initial = useInitialTicket(capabilities, initialContext);
  return (
    <SupportComposer
      key={initialContext ? `${initialContext.type}:${initialContext.id}` : undefined}
      capabilities={capabilities}
      actions={actions}
      {...initial}
      onReject={(error) => {
        if (error.kind === 'unauthenticated' || error.kind === 'session-changed') onReject(error);
      }}
      onSuccess={({ ticket }) => {
        void invalidateSupport(scope, ticket.id);
        onCreated(ticket.id);
      }}
    />
  );
}
