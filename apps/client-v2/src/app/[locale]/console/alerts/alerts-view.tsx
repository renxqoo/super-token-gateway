'use client';

import { useState } from 'react';
import { Bell, Plus, Send, Trash2 } from 'lucide-react';
import { Button } from '../../../../components/ui/button';
import { Card } from '../../../../components/ui/card';
import { Input } from '../../../../components/ui/input';
import { toast } from '../../../../components/ui/toast';
import { ConsolePageHeading } from '../../../../modules/console';
import type {
  AlertRuleKind,
  AlertRuleSummary,
  AlertsSnapshot,
  ConsoleOwner,
} from '../../../../modules/console/service/server';
import {
  createAlertAction,
  deleteAlertAction,
  refreshAlertsAction,
  testAlertAction,
  toggleAlertAction,
} from '../../../_actions/settings';

function AlertRuleListCard({
  rules,
  pending,
  onToggle,
  onTest,
  onDelete,
}: {
  rules: AlertRuleSummary[];
  pending: boolean;
  onToggle: (ruleId: string, enabled: boolean) => void;
  onTest: (ruleId: string) => void;
  onDelete: (ruleId: string) => void;
}) {
  return (
    <Card className="ambient-card rounded-[24px] border-0 p-6">
      <h2 className="mb-4 text-base font-semibold text-foreground">Active Rules</h2>
      {rules.length === 0 ? (
        <p className="text-sm text-on-surface-variant">No alert rules configured yet.</p>
      ) : (
        <div className="divide-y divide-surface-container">
          {rules.map((rule) => (
            <div key={rule.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <div className="text-sm font-semibold text-foreground">
                  {rule.kind === 'LOW_BALANCE' ? 'Low Balance' : 'Daily Spend'} · $
                  {rule.thresholdUsd}
                </div>
                <div className="text-xs text-on-surface-variant">
                  {rule.enabled ? 'Enabled' : 'Paused'} ·{' '}
                  {rule.webhookConfigured ? 'Webhook configured' : 'In-console log only'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => onToggle(rule.id, !rule.enabled)}
                >
                  {rule.enabled ? 'Pause' : 'Enable'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => onTest(rule.id)}
                  className="gap-1"
                >
                  <Send className="size-3.5" aria-hidden="true" />
                  Test
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => onDelete(rule.id)}
                  aria-label="Delete alert rule"
                >
                  <Trash2 className="size-4 text-destructive" aria-hidden="true" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export function AlertsView({
  owner,
  initial,
}: {
  owner: ConsoleOwner;
  initial: AlertsSnapshot | null;
}) {
  const [snapshot, setSnapshot] = useState<AlertsSnapshot | null>(initial);
  const [kind, setKind] = useState<AlertRuleKind>('LOW_BALANCE');
  const [thresholdUsd, setThresholdUsd] = useState('10.00');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [pending, setPending] = useState(false);

  async function reload() {
    const res = await refreshAlertsAction(owner);
    if (res.ok) setSnapshot(res.data);
  }

  async function runRuleMutation(
    op: () => Promise<{ ok: boolean }>,
    okMsg: string,
    errMsg: string,
  ) {
    setPending(true);
    const res = await op();
    setPending(false);
    if (res.ok) {
      await reload();
      toast.add({ title: okMsg, type: 'success' });
    } else {
      toast.add({ title: errMsg, type: 'error' });
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    await runRuleMutation(
      () =>
        createAlertAction(owner, {
          kind,
          thresholdUsd,
          webhookUrl: webhookUrl.trim() || undefined,
          enabled: true,
        }),
      'Alert rule created',
      'Unable to create alert rule',
    );
    setWebhookUrl('');
  }

  const rules = snapshot?.rules ?? [];
  const deliveries = snapshot?.recentDeliveries ?? [];

  return (
    <div className="space-y-6">
      <ConsolePageHeading
        title="Budget & Balance Alerts"
        description="Receive automated notifications when your balance drops below a threshold or daily spend spikes."
      />
      <Card className="ambient-card rounded-[24px] border-0 p-6">
        <div className="mb-4 flex items-center gap-2">
          <Bell className="size-4 text-brand-secondary" aria-hidden="true" />
          <h2 className="text-base font-semibold text-foreground">Create Alert Rule</h2>
        </div>
        <form onSubmit={(e) => void handleCreate(e)} className="grid gap-4 md:grid-cols-4">
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium text-on-surface-variant">Rule Type</span>
            <select
              value={kind}
              onChange={(e) =>
                setKind(e.target.value === 'DAILY_SPEND' ? 'DAILY_SPEND' : 'LOW_BALANCE')
              }
              className="h-10 rounded-xl border border-border bg-card px-3 text-sm text-foreground"
            >
              <option value="LOW_BALANCE">Low Balance</option>
              <option value="DAILY_SPEND">Daily Spend Limit</option>
            </select>
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium text-on-surface-variant">Threshold (USD)</span>
            <Input
              value={thresholdUsd}
              onChange={(e) => setThresholdUsd(e.target.value)}
              placeholder="10.00"
              required
            />
          </label>
          <label className="grid gap-1.5 text-sm">
            <span className="font-medium text-on-surface-variant">Webhook URL (optional)</span>
            <Input
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://hooks.example.com/alerts"
            />
          </label>
          <div className="flex items-end">
            <Button type="submit" disabled={pending} className="w-full gap-1.5 rounded-full">
              <Plus className="size-4" aria-hidden="true" />
              Add Rule
            </Button>
          </div>
        </form>
      </Card>
      <AlertRuleListCard
        rules={rules}
        pending={pending}
        onToggle={(id, enabled) =>
          void runRuleMutation(
            () => toggleAlertAction(owner, id, enabled),
            enabled ? 'Alert enabled' : 'Alert paused',
            'Unable to update alert',
          )
        }
        onTest={(id) =>
          void runRuleMutation(
            () => testAlertAction(owner, id),
            'Test event recorded',
            'Unable to test alert',
          )
        }
        onDelete={(id) =>
          void runRuleMutation(
            () => deleteAlertAction(owner, id),
            'Alert rule deleted',
            'Unable to delete alert',
          )
        }
      />
      {deliveries.length > 0 && (
        <Card className="ambient-card rounded-[24px] border-0 p-6">
          <h2 className="mb-4 text-base font-semibold text-foreground">Recent Deliveries</h2>
          <div className="divide-y divide-surface-container text-sm">
            {deliveries.slice(0, 10).map((d) => (
              <div key={d.id} className="flex items-center justify-between py-2.5">
                <span className="font-mono text-xs text-on-surface-variant">{d.ruleId}</span>
                <span className="rounded-full bg-surface-container px-2.5 py-0.5 text-xs font-medium">
                  {d.status}
                </span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
