'use client';

import { Activity } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { LocalTime } from '../../../components/ui/local-time';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { useConsolePageMessages, CreditAmount } from '../index';
import type { CoreKey } from './core-keys-contract';

type KeyDetails = CoreKey & {
  activity?: {
    lastUsed?: string;
    sourceIp?: string;
    requests?: string;
    rateLimit?: string;
  };
};

export function KeyActivity({ apiKey }: { apiKey: KeyDetails }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const locale = useLocale();
  const copy = useConsolePageMessages().tools;
  const t = useTranslations('console.keyPage');
  const a = useTranslations('analytics.core');
  const label = `${a('details')} · ${apiKey.name}`;
  const { activity } = apiKey;
  const fields = [
    { label: t('credential'), value: apiKey.maskedKey },
    { label: a('charge'), value: <CreditAmount micro={apiKey.spentMicro} /> },
    {
      label: t('liveBudgetLabel'),
      value:
        apiKey.budgetMicro === null ? (
          t('unlimitedBudget')
        ) : (
          <CreditAmount micro={apiKey.budgetMicro} />
        ),
    },
    {
      label: copy.lastUsed,
      value: activity?.lastUsed ? <LocalTime timestamp={activity.lastUsed} /> : null,
    },
    {
      label: copy.requests,
      value:
        activity?.requests != null
          ? new Intl.NumberFormat(locale).format(BigInt(activity.requests))
          : null,
    },
    { label: copy.sourceIp, value: activity?.sourceIp },
    { label: copy.rate, value: activity?.rateLimit },
  ];
  return (
    <>
      <Button
        ref={trigger}
        aria-label={label}
        title={label}
        variant="ghost"
        size="icon"
        className="size-8 min-h-8 rounded-lg"
        onClick={() => setOpen(true)}
      >
        <Activity aria-hidden />
      </Button>
      <Dialog
        title={label}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
        closeLabel={t('close')}
        size="compact"
      >
        <dl className="divide-y text-sm">
          {fields.map((field) => (
            <div
              className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
              key={field.label}
            >
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0 text-end font-medium wrap-anywhere">
                <bdi>{field.value ?? '-'}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </>
  );
}
