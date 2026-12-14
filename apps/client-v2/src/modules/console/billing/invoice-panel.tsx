'use client';

import { useState, useTransition } from 'react';
import { FileText } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { CopyButton } from '../../../components/ui/copy-button';
import { Input } from '../../../components/ui/input';
import { toast } from '../../../components/ui/toast';
import { useTranslations } from '../../../lib/i18n';
import type { AuthResult } from '../../auth';
import { useConsolePageMessages, ConsoleReport } from '../index';

export interface InvoiceRow {
  id: string;
  invoiceNumber: string | null;
  company: string;
  orderId: string;
  createdAt: string | null;
  state: string | null;
  pdfUrl?: string | null;
}

export type SubmitInvoiceAction = (input: {
  legalName: string;
  taxId?: string;
  orderId?: string;
  amountMinor?: number;
}) => Promise<AuthResult<InvoiceRow>>;

export function InvoicePanel({
  invoices = [],
  onRequestInvoice,
}: {
  invoices?: readonly InvoiceRow[];
  onRequestInvoice?: SubmitInvoiceAction;
}) {
  const { tools: copy } = useConsolePageMessages();
  const t = useTranslations('billing');
  const table = useTranslations('analytics.table');
  const docs = useTranslations('docs');
  const model = useTranslations('cmsModel');
  const [rows, setRows] = useState<readonly InvoiceRow[]>(invoices);
  const [fields, setFields] = useState({ company: '', tax: '', orderId: '', amountUsd: '10' });
  const [pending, startTransition] = useTransition();
  const labels = { company: copy.company, tax: copy.tax, orderId: t('orderId') };
  const names = ['company', 'orderId', 'tax'] as const;
  const ready = fields.company.trim().length > 0;
  const summary = [
    copy.newInvoice,
    ...names
      .filter((key) => fields[key].trim())
      .map((key) => `${labels[key]} · ${fields[key].trim()}`),
  ].join('\n');

  function handleSubmit() {
    if (!ready || !onRequestInvoice) return;
    const usd = Number(fields.amountUsd);
    const amountMinor = Number.isFinite(usd) && usd >= 1 ? Math.round(usd * 100) : 1000;
    startTransition(async () => {
      const res = await onRequestInvoice({
        legalName: fields.company.trim(),
        taxId: fields.tax.trim(),
        orderId: fields.orderId.trim() || undefined,
        amountMinor,
      });
      if (res.ok) {
        setRows((prev) => [res.data, ...prev]);
        setFields({ company: '', tax: '', orderId: '', amountUsd: '10' });
        toast.add({ title: copy.newInvoice, type: 'success' });
      } else {
        toast.add({ title: res.error.message ?? 'Invoice request failed', type: 'error' });
      }
    });
  }

  return (
    <div className="space-y-4">
      <Card className="grid min-w-0 gap-5 rounded-2xl border p-5 shadow-xs sm:p-6 md:grid-cols-2 md:gap-8">
        <fieldset className="min-w-0 space-y-3">
          <legend className="mb-4 font-heading text-base font-semibold">{copy.newInvoice}</legend>
          {names.map((key) => (
            <label key={key} className="grid gap-1.5 text-xs font-medium">
              {labels[key]}
              {key === 'company' ? ' *' : ''}
              <Input
                value={fields[key]}
                required={key === 'company'}
                maxLength={128}
                disabled={pending}
                onChange={(event) => setFields({ ...fields, [key]: event.target.value })}
              />
            </label>
          ))}
          <label className="grid gap-1.5 text-xs font-medium">
            Amount (USD)
            <Input
              type="number"
              min={1}
              step="0.01"
              value={fields.amountUsd}
              disabled={pending}
              onChange={(event) => setFields({ ...fields, amountUsd: event.target.value })}
            />
          </label>
        </fieldset>
        <div className="flex min-w-0 flex-col gap-4 rounded-xl bg-surface-low p-4 sm:p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            <FileText className="size-4" aria-hidden />
            {copy.preview}
          </h3>
          <dl className="grid gap-3 text-sm">
            {names.map((key) => (
              <div key={key} className="flex items-start justify-between gap-3">
                <dt className="text-on-surface-variant">{labels[key]}</dt>
                <dd className="min-w-0 text-end font-medium wrap-anywhere">
                  <bdi>{fields[key].trim() || '-'}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          <div className="mt-auto flex flex-wrap items-center gap-3 border-t pt-4">
            {ready && (
              <CopyButton
                failedLabel={model('copyFailed')}
                value={summary}
                label={docs('copy')}
                copiedLabel={model('copied')}
              />
            )}
            {ready && onRequestInvoice && (
              <Button
                type="button"
                size="sm"
                disabled={pending}
                className="ms-auto min-h-9"
                onClick={handleSubmit}
              >
                {copy.newInvoice}
              </Button>
            )}
          </div>
        </div>
      </Card>
      <Card className="overflow-hidden rounded-2xl border shadow-xs">
        <ConsoleReport
          title={copy.invoices}
          rows={rows}
          file="oneaster_invoices.csv"
          columns={[
            { key: 'invoiceNumber', label: copy.invoiceNumber },
            { key: 'company', label: copy.company },
            { key: 'orderId', label: t('orderId') },
            { key: 'createdAt', label: t('date'), format: 'time' },
            { key: 'state', label: table('status') },
          ]}
        />
      </Card>
    </div>
  );
}
