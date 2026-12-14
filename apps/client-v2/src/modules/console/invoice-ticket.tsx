'use client';

import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import { usePathname } from '../../lib/navigation';

interface InvoiceDraft {
  title: string;
  content: string;
}
function createInvoiceHandoff() {
  let draft: InvoiceDraft | null = null;
  return {
    read: () => draft,
    prepare: (value: InvoiceDraft | null) => {
      draft = value;
    },
  };
}
const InvoiceTicket = createContext<ReturnType<typeof createInvoiceHandoff> | null>(null);

export function InvoiceTicketProvider({ children }: { children: ReactNode }) {
  const [handoff] = useState(createInvoiceHandoff);
  const pathname = usePathname();
  useEffect(() => {
    if (!pathname.endsWith('/console/support/new') && !pathname.endsWith('/console/billing'))
      handoff.prepare(null);
  }, [pathname, handoff]);
  return <InvoiceTicket value={handoff}>{children}</InvoiceTicket>;
}

export function usePrepareInvoiceTicket() {
  return useContext(InvoiceTicket)?.prepare;
}

export function useInvoiceTicket() {
  const handoff = useContext(InvoiceTicket);
  const [draft] = useState(() => handoff?.read());
  const clear = handoff?.prepare;
  useEffect(() => {
    clear?.(null);
  }, [clear]);
  return draft;
}
