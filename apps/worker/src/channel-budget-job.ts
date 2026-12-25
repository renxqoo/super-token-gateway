import { fastUuidV7, loadCurrencyDecimalsMap, type ChannelSoftBudgetWindow } from "@gateway/db";
import {
  convertAtomsByActiveFx,
  DEFAULT_CURRENCY_DECIMALS,
  type ActiveFxRateEntry,
  type CurrencyDecimalsMap,
} from "@gateway/kernel";
import { safeFetch } from "@gateway/runtime";
import type { SQL } from "bun";
import { signAlertPayload } from "./alerts-and-mail-job.ts";
import type { ChannelHealthJobOptions } from "./channel-health-job.ts";
import { asJsonParam, insertChannelHealthEvent } from "./channel-probe-job.ts";

type SoftBudgetChannelRow = {
  id: string;
  name: string;
  soft_budget_usd_atoms: string;
  soft_budget_currency?: string | null | undefined;
  soft_budget_window: ChannelSoftBudgetWindow;
};

type CurrencySpendGroupRow = {
  supplier_currency: string;
  supplier_cost_atoms: string;
  supplier_cost_usd_atoms: string;
};

async function sendSoftBudgetAlert(
  webhookUrl: string,
  payload: Record<string, unknown>,
  options: {
    readonly allowPrivate: boolean;
    readonly privateCidrs: readonly string[];
    readonly signingSecret?: string | undefined;
    readonly fetchImpl?: typeof fetch | undefined;
  },
): Promise<void> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(webhookUrl);
  } catch {
    return;
  }
  if (!options.allowPrivate && parsedUrl.protocol !== "https:") return;
  const rawBody = JSON.stringify(payload);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.signingSecret) {
    const signature = signAlertPayload(rawBody, options.signingSecret);
    headers["x-stg-alert-signature"] = signature;
    headers["x-stg-signature"] = signature;
  }
  const send = options.fetchImpl;
  await safeFetch(
    parsedUrl,
    { method: "POST", headers, body: rawBody, signal: AbortSignal.timeout(5_000) },
    options.allowPrivate,
    options.privateCidrs,
    send ? (url, init) => send(url, init) : fetch,
  )
    .then((res) => res.body?.cancel().catch(() => undefined))
    .catch(() => undefined);
}

function sumSpendInBudgetCurrency(
  grouped: readonly CurrencySpendGroupRow[],
  budgetCurrency: string,
  fxRows: readonly ActiveFxRateEntry[],
  decimalsMap: CurrencyDecimalsMap,
): { readonly spent: bigint; readonly fxMissing: boolean } {
  let spent = 0n;
  for (const g of grouped) {
    const usdAtoms = BigInt(g.supplier_cost_usd_atoms);
    const rawAtoms = BigInt(g.supplier_cost_atoms);
    if (budgetCurrency === "USD") {
      spent += g.supplier_currency === "USD" && usdAtoms === 0n ? rawAtoms : usdAtoms;
      continue;
    }
    if (g.supplier_currency === budgetCurrency) {
      spent += rawAtoms;
      continue;
    }
    if (usdAtoms === 0n && rawAtoms === 0n) continue;
    const converted = convertAtomsByActiveFx({
      atoms: usdAtoms > 0n ? usdAtoms : rawAtoms,
      fromCurrency: usdAtoms > 0n ? "USD" : g.supplier_currency,
      toCurrency: budgetCurrency,
      fxRows,
      decimalsMap,
      rounding: "ceil",
    });
    if (converted === null) return { spent, fxMissing: true };
    spent += converted;
  }
  return { spent, fxMissing: false };
}

export async function checkChannelSoftBudgets(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<{
  channelsBudgetChecked: number;
  channelsAutoDisabled: number;
  disabledChannelIds: string[];
}> {
  const channels = await db<SoftBudgetChannelRow[]>`
    SELECT id, name, soft_budget_usd_atoms::text, soft_budget_currency, soft_budget_window
    FROM public.channels
    WHERE enabled = true AND soft_budget_usd_atoms IS NOT NULL AND soft_budget_window IS NOT NULL
    ORDER BY id ASC
  `;
  if (channels.length === 0) {
    return { channelsBudgetChecked: 0, channelsAutoDisabled: 0, disabledChannelIds: [] };
  }

  const needsFx = channels.some((ch) => (ch.soft_budget_currency ?? "USD") !== "USD");
  let fxRows: ActiveFxRateEntry[] = [];
  let decimalsMap: CurrencyDecimalsMap = { ...DEFAULT_CURRENCY_DECIMALS };
  if (needsFx) {
    const [fx, decimals] = await Promise.all([
      db<ActiveFxRateEntry[]>`
        SELECT base_currency, quote_currency, rate_numerator::text, rate_denominator::text
        FROM public.fx_rate_versions
        WHERE cancelled_at IS NULL AND effective_from <= now()
          AND (effective_to IS NULL OR effective_to > now())
        ORDER BY effective_from DESC, id ASC
      `,
      loadCurrencyDecimalsMap(db),
    ]);
    fxRows = fx;
    decimalsMap = decimals;
  }

  const now = new Date();
  const [utcYear, utcMonth, utcDay] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
  const dayStartIso = new Date(Date.UTC(utcYear, utcMonth, utcDay)).toISOString();
  const nextDayIso = new Date(Date.UTC(utcYear, utcMonth, utcDay + 1)).toISOString();
  const monthStartIso = new Date(Date.UTC(utcYear, utcMonth, 1)).toISOString();
  const nextMonthIso = new Date(Date.UTC(utcYear, utcMonth + 1, 1)).toISOString();
  const disabledChannelIds: string[] = [];

  for (const channel of channels) {
    const budget = BigInt(channel.soft_budget_usd_atoms);
    const budgetCurrency = channel.soft_budget_currency ?? "USD";
    const isDaily = channel.soft_budget_window === "DAILY";
    const windowStartIso = isDaily ? dayStartIso : monthStartIso;
    const windowEndIso = isDaily ? nextDayIso : nextMonthIso;

    const grouped = await db<CurrencySpendGroupRow[]>`
      SELECT
        supplier_currency,
        coalesce(sum(
          CASE
            WHEN refunded_atoms <= 0 OR customer_cost_atoms <= 0 THEN supplier_cost_atoms
            WHEN refunded_atoms >= customer_cost_atoms THEN 0::bigint
            ELSE floor((supplier_cost_atoms::numeric * (customer_cost_atoms - refunded_atoms)::numeric) / customer_cost_atoms::numeric)::bigint
          END
        ), 0)::text AS supplier_cost_atoms,
        coalesce(sum(
          CASE
            WHEN refunded_atoms <= 0 OR customer_cost_atoms <= 0 THEN supplier_cost_usd_atoms
            WHEN refunded_atoms >= customer_cost_atoms THEN 0::bigint
            ELSE floor((supplier_cost_usd_atoms::numeric * (customer_cost_atoms - refunded_atoms)::numeric) / customer_cost_atoms::numeric)::bigint
          END
        ), 0)::text AS supplier_cost_usd_atoms
      FROM public.usage_charges
      WHERE channel_id = ${channel.id}::uuid
        AND status = 'SETTLED'
        AND created_at >= ${windowStartIso}::timestamptz
        AND created_at < ${windowEndIso}::timestamptz
      GROUP BY supplier_currency
    `;

    const { spent, fxMissing } = sumSpendInBudgetCurrency(
      grouped,
      budgetCurrency,
      fxRows,
      decimalsMap,
    );
    if (fxMissing) {
      console.warn(
        JSON.stringify({
          service: "worker",
          event: "soft_budget_fx_missing",
          channel_id: channel.id,
          channel_name: channel.name,
          budget_currency: budgetCurrency,
          window: channel.soft_budget_window,
        }),
      );
      continue;
    }
    if (spent < budget) continue;

    const reason = `soft_budget_exceeded:${channel.soft_budget_window}:${budgetCurrency}:${spent.toString()}/${budget.toString()}`;
    const updated = await db<{ id: string }[]>`
      UPDATE public.channels
      SET enabled = false, auto_disabled_reason = ${reason}
      WHERE id = ${channel.id}::uuid AND enabled = true
      RETURNING id
    `;
    if (updated.length === 0) continue;

    disabledChannelIds.push(channel.id);
    await insertChannelHealthEvent(db, {
      channelId: channel.id,
      eventType: "SOFT_BUDGET_DISABLED",
      detail: {
        channel_name: channel.name,
        window: channel.soft_budget_window,
        currency: budgetCurrency,
        spent_atoms: spent.toString(),
        soft_budget_atoms: budget.toString(),
      },
    });
    const auditPayload = {
      channel_name: channel.name,
      window: channel.soft_budget_window,
      currency: budgetCurrency,
      spent_usd_atoms: spent.toString(),
      soft_budget_usd_atoms: budget.toString(),
    };
    await db`
      INSERT INTO public.admin_audit_logs (id, actor_user_id, action, target_type, target_id, payload)
      VALUES (${fastUuidV7()}::uuid, NULL, 'channel.soft_budget_disabled', 'channel', ${channel.id}, ${asJsonParam(db, auditPayload)})
    `;

    if (options.alertWebhookUrl) {
      await sendSoftBudgetAlert(
        options.alertWebhookUrl,
        {
          event: "channel.soft_budget_disabled",
          channel_id: channel.id,
          ...auditPayload,
          occurred_at: now.toISOString(),
        },
        {
          allowPrivate: options.allowPrivateWebhooks ?? false,
          privateCidrs: options.privateWebhookCidrs ?? [],
          signingSecret: options.alertSigningSecret,
          fetchImpl: options.fetchImpl,
        },
      );
    }
  }

  if (disabledChannelIds.length > 0) {
    await options.invalidateConfig?.("channel_soft_budget_disabled");
  }
  return {
    channelsBudgetChecked: channels.length,
    channelsAutoDisabled: disabledChannelIds.length,
    disabledChannelIds,
  };
}
