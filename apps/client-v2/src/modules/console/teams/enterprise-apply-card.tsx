'use client';

import { useEffect, useState, useTransition } from 'react';
import { Building2 } from 'lucide-react';
import { Badge } from '../../../components/ui/badge';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Input } from '../../../components/ui/input';
import { toast } from '../../../components/ui/toast';
import type { AuthResult } from '../../auth';

export interface EnterpriseApplicationSummary {
  id: string;
  company_name: string;
  contact_email: string | null;
  status: string;
  created_at: string;
  rejection_reason?: string | null;
}

export interface EnterpriseApplicationActions {
  list: () => Promise<AuthResult<EnterpriseApplicationSummary[]>>;
  create: (input: {
    companyName: string;
    contactEmail: string;
    note?: string;
  }) => Promise<AuthResult<{ id: string }>>;
}

export function EnterpriseApplyCard({
  enterpriseActions,
}: {
  enterpriseActions?: EnterpriseApplicationActions;
}) {
  const [apps, setApps] = useState<EnterpriseApplicationSummary[]>([]);
  const [open, setOpen] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [note, setNote] = useState('');
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    if (enterpriseActions) {
      void (async () => {
        const res = await enterpriseActions.list();
        if (active && res.ok) setApps(res.data);
      })();
    }
    return () => {
      active = false;
    };
  }, [enterpriseActions]);

  if (!enterpriseActions) return null;

  return (
    <Card className="ambient-card rounded-2xl border border-border bg-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-low text-on-surface-variant">
            <Building2 className="size-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="font-heading text-base font-semibold text-foreground">
              Enterprise Workspace
            </h2>
            <p className="text-xs text-muted-foreground">
              Apply for an Enterprise organization with shared funding pool, RBAC, member quota
              allocations, and audit logs.
            </p>
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen((prev) => !prev)}>
          {open ? 'Close' : 'Apply for Enterprise'}
        </Button>
      </div>

      {open && (
        <form
          className="grid gap-3 border-t border-surface-container pt-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            startTransition(async () => {
              const res = await enterpriseActions.create({
                companyName,
                contactEmail,
                note,
              });
              if (res.ok) {
                setCompanyName('');
                setContactEmail('');
                setNote('');
                setOpen(false);
                toast.add({ title: 'Enterprise application submitted', type: 'success' });
                const refreshed = await enterpriseActions.list();
                if (refreshed.ok) setApps(refreshed.data);
              } else {
                toast.add({
                  title: res.error.message ?? 'Could not submit application',
                  type: 'error',
                });
              }
            });
          }}
        >
          <Input
            required
            placeholder="Company / Organization Name"
            value={companyName}
            onChange={(e) => setCompanyName(e.target.value)}
            disabled={pending}
          />
          <Input
            type="email"
            required
            placeholder="Enterprise Contact Email"
            value={contactEmail}
            onChange={(e) => setContactEmail(e.target.value)}
            disabled={pending}
          />
          <Input
            placeholder="Use case / expected volume (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            disabled={pending}
            className="sm:col-span-2"
          />
          <div className="sm:col-span-2 flex justify-end">
            <Button
              type="submit"
              size="sm"
              disabled={pending || !companyName.trim() || !contactEmail.trim()}
            >
              Submit Application
            </Button>
          </div>
        </form>
      )}

      {apps.length > 0 && (
        <div className="divide-y divide-surface-container border-t border-surface-container pt-3">
          {apps.map((app) => (
            <div
              key={app.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
            >
              <div>
                <span className="font-medium text-foreground">{app.company_name}</span>
                {app.rejection_reason && (
                  <p
                    className={`text-xs ${app.status === 'REJECTED' ? 'text-destructive' : 'text-muted-foreground'}`}
                  >
                    {app.rejection_reason}
                  </p>
                )}
              </div>
              <Badge
                variant={app.status === 'APPROVED' || app.status === 'OPEN' ? 'default' : 'tonal'}
              >
                {app.status}
              </Badge>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
