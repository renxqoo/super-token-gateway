'use client';

import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { Button } from '../../../../components/ui/button';
import { Card } from '../../../../components/ui/card';
import { Input } from '../../../../components/ui/input';
import { toast } from '../../../../components/ui/toast';
import { ConsolePageHeading } from '../../../../modules/console';
import type {
  AccountPreferencesSnapshot,
  ConsoleOwner,
  ProviderSortPreference,
} from '../../../../modules/console/service/server';
import { savePreferencesAction } from '../../../_actions/settings';

function parseCsvList(value: string): string[] {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

export function PreferencesView({
  owner,
  initial,
}: {
  owner: ConsoleOwner;
  initial: AccountPreferencesSnapshot | null;
}) {
  const [sort, setSort] = useState<ProviderSortPreference>(
    initial?.defaultProviderSort ?? 'default',
  );
  const [allowed, setAllowed] = useState((initial?.allowedProviders ?? []).join(', '));
  const [ignored, setIgnored] = useState((initial?.ignoredProviders ?? []).join(', '));
  const [fallbacks, setFallbacks] = useState((initial?.fallbackModels ?? []).join(', '));
  const [zdrOnly, setZdrOnly] = useState(initial?.zdrOnly ?? false);
  const [synced, setSynced] = useState(initial?.gatewaySynced ?? false);
  const [pending, setPending] = useState(false);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    const res = await savePreferencesAction(owner, {
      defaultProviderSort: sort,
      allowedProviders: parseCsvList(allowed),
      ignoredProviders: parseCsvList(ignored),
      fallbackModels: parseCsvList(fallbacks),
      zdrOnly,
    });
    setPending(false);
    if (res.ok) {
      setSynced(res.data.gatewaySynced);
      toast.add({ title: 'Routing preferences saved', type: 'success' });
    } else {
      toast.add({ title: 'Unable to save routing preferences', type: 'error' });
    }
  }

  return (
    <div className="space-y-6">
      <ConsolePageHeading
        title="Routing & Provider Preferences"
        description="Control default provider ordering, zero-data-retention filtering, and fallback models across API calls."
      />
      <Card className="ambient-card rounded-[24px] border-0 p-6">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="size-4 text-brand-secondary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">Default Routing Policy</h2>
          </div>
          <span className="rounded-full bg-surface-container px-3 py-1 text-xs font-medium text-on-surface-variant">
            Gateway: {synced ? 'Synced' : 'Pending Sync'}
          </span>
        </div>
        <form onSubmit={(e) => void handleSave(e)} className="grid max-w-2xl gap-5">
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium text-on-surface-variant">Provider Sort Strategy</span>
            <select
              value={sort}
              onChange={(e) => {
                const v = e.target.value;
                if (v === 'price' || v === 'latency' || v === 'throughput') setSort(v);
                else setSort('default');
              }}
              className="h-10 rounded-xl border border-border bg-card px-3 text-sm text-foreground"
            >
              <option value="default">Default (Balanced)</option>
              <option value="price">Lowest Price</option>
              <option value="latency">Lowest Latency</option>
              <option value="throughput">Highest Throughput</option>
            </select>
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium text-on-surface-variant">
              Allowed Providers (comma-separated, optional)
            </span>
            <Input
              value={allowed}
              onChange={(e) => setAllowed(e.target.value)}
              placeholder="openai, anthropic"
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium text-on-surface-variant">
              Ignored Providers (comma-separated, optional)
            </span>
            <Input
              value={ignored}
              onChange={(e) => setIgnored(e.target.value)}
              placeholder="provider-slug"
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium text-on-surface-variant">
              Fallback Models (comma-separated, optional)
            </span>
            <Input
              value={fallbacks}
              onChange={(e) => setFallbacks(e.target.value)}
              placeholder="gpt-4o-mini, claude-3-5-haiku"
            />
          </label>
          <label className="flex items-center gap-3 text-sm font-medium text-foreground">
            <input
              type="checkbox"
              checked={zdrOnly}
              onChange={(e) => setZdrOnly(e.target.checked)}
              className="size-4 rounded border-border accent-brand-secondary"
            />
            Zero Data Retention (ZDR) endpoints only
          </label>
          <div>
            <Button type="submit" disabled={pending} className="rounded-full px-6">
              {pending ? 'Saving…' : 'Save Preferences'}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
