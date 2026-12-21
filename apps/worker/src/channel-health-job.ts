import type { QuotaGuard } from "@gateway/billing";
import { fastUuidV7, type ChannelRoutingPolicy, type ChannelSoftBudgetWindow } from "@gateway/db";
import { resolveChannelProvider } from "@gateway/providers";
import {
  createTransport,
  decryptWithKeyring,
  safeFetch,
  type EncryptionKeyring,
} from "@gateway/runtime";
import type { SQL } from "bun";

export type ConfigInvalidator = (reason: string) => Promise<void>;

export type ChannelHealthJobOptions = {
  readonly keyring: EncryptionKeyring | null;
  readonly quotaGuard: QuotaGuard | null;
  readonly invalidateConfig?: ConfigInvalidator | undefined;
  readonly alertWebhookUrl?: string | undefined;
  readonly allowPrivateUpstream?: boolean | undefined;
  readonly privateUpstreamCidrs?: readonly string[] | undefined;
  readonly probeTimeoutMs?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

export type ChannelHealthJobSummary = {
  readonly keysProbed: number;
  readonly keysRecovered: number;
  readonly channelsBudgetChecked: number;
  readonly channelsAutoDisabled: number;
  readonly disabledChannelIds: readonly string[];
};

type CooledKeyRow = {
  key_id: string;
  channel_id: string;
  encrypted_secret: string;
  cooldown_until: string;
  provider_preset: string;
  base_url: string;
  routing_policy: ChannelRoutingPolicy | string | null;
};

type SoftBudgetChannelRow = {
  id: string;
  name: string;
  soft_budget_usd_atoms: string;
  soft_budget_window: ChannelSoftBudgetWindow;
};

type SpendSumRow = {
  spent_usd_atoms: string;
};

function parsePolicy(raw: ChannelRoutingPolicy | string | null): ChannelRoutingPolicy {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as ChannelRoutingPolicy;
    } catch {
      return {};
    }
  }
  return raw;
}

function buildProbeTarget(
  presetKey: string,
  baseUrl: string,
  routingPolicy: ChannelRoutingPolicy,
  secret: string,
): { url: URL; headers: Record<string, string> } | null {
  const resolved = resolveChannelProvider(presetKey, {
    base_url: baseUrl,
    routing_policy: routingPolicy,
  });
  if (!resolved) return null;
  const config = resolved.provider.config;
  const probePath = config.model_list_probe?.path ?? "/v1/models";
  const base = new URL(resolved.baseUrl);
  const url = config.model_list_probe?.origin_relative
    ? new URL(probePath, base.origin)
    : new URL(`${base.pathname.replace(/\/+$/, "")}/${probePath.replace(/^\/+/, "")}`, base.origin);
  const headers: Record<string, string> = {
    accept: "application/json",
    ...config.extra_headers,
  };
  const auth = config.model_list_probe?.auth ?? config.auth;
  switch (auth.scheme) {
    case "none":
      return { url, headers };
    case "bearer":
      if (secret) headers.authorization = `Bearer ${secret}`;
      return { url, headers };
    case "header":
      if (secret) headers[auth.header_name] = `${auth.prefix ?? ""}${secret}`;
      return { url, headers };
    case "query":
      if (secret) url.searchParams.set(auth.param_name, secret);
      return { url, headers };
    case "azure_key":
      if (secret && !secret.startsWith("{")) {
        headers["api-key"] = secret;
        if (auth.default_api_version) {
          url.searchParams.set("api-version", auth.default_api_version);
        }
        return { url, headers };
      }
      return null;
    default:
      return null;
  }
}

export async function probeCooledDownKeys(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<{ keysProbed: number; keysRecovered: number }> {
  const rows = await db<CooledKeyRow[]>`
    SELECT
      k.id AS key_id,
      k.channel_id,
      k.encrypted_secret,
      to_char(k.cooldown_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cooldown_until,
      c.provider_preset,
      c.base_url,
      c.routing_policy
    FROM public.channel_keys k
    JOIN public.channels c ON c.id = k.channel_id
    WHERE k.enabled = true
      AND c.enabled = true
      AND k.cooldown_until IS NOT NULL
      AND k.cooldown_until <= now()
    ORDER BY k.cooldown_until ASC, k.id ASC
    LIMIT 64
  `;
  if (rows.length === 0) return { keysProbed: 0, keysRecovered: 0 };

  const transport = createTransport(16);
  const timeoutMs = options.probeTimeoutMs ?? 5_000;
  const nowMs = Date.now();
  let keysProbed = 0;
  let keysRecovered = 0;

  try {
    for (const row of rows) {
      const cooldownMs = Date.parse(row.cooldown_until);
      const expired = Number.isFinite(cooldownMs) && cooldownMs <= nowMs;
      let recovered = false;
      let decryptFailed = false;

      if (options.keyring) {
        let secret: string | null = null;
        try {
          secret = decryptWithKeyring(
            row.encrypted_secret,
            options.keyring,
            `channel_key:${row.channel_id}:${row.key_id}`,
          );
        } catch (error) {
          decryptFailed = true;
          console.error(
            JSON.stringify({
              service: "worker",
              event: "channel_key_decrypt_failed",
              channel_id: row.channel_id,
              key_id: row.key_id,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
        if (!decryptFailed) {
          const target =
            secret !== null
              ? buildProbeTarget(
                  row.provider_preset,
                  row.base_url,
                  parsePolicy(row.routing_policy),
                  secret,
                )
              : null;
          if (target) {
            keysProbed += 1;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(new Error("probe_timeout")), timeoutMs);
            timer.unref();
            try {
              const result = await transport.fetchFast(
                target.url,
                {
                  method: "GET",
                  headers: target.headers,
                  signal: controller.signal,
                  dispatchDeadline: performance.now() + timeoutMs,
                },
                options.allowPrivateUpstream ?? false,
                options.privateUpstreamCidrs ?? [],
              );
              const status = result.fast ? result.status : result.response.status;
              if (!result.fast) {
                void result.response.body?.cancel().catch(() => undefined);
              }
              recovered = status >= 200 && status < 300;
            } catch {
              recovered = false;
            } finally {
              clearTimeout(timer);
            }
          } else {
            recovered = expired;
          }
        }
      } else {
        recovered = expired;
      }

      if (recovered && !decryptFailed) {
        const updated = await db<{ id: string }[]>`
          UPDATE public.channel_keys
          SET cooldown_until = NULL, consecutive_failures = 0, last_error_code = NULL
          WHERE id = ${row.key_id}::uuid
            AND cooldown_until = ${row.cooldown_until}::timestamptz
          RETURNING id
        `;
        if (updated.length > 0) keysRecovered += 1;
      }
    }
  } finally {
    transport.close();
  }

  if (keysRecovered > 0) {
    await options.invalidateConfig?.("channel_keys_recovered");
  }
  return { keysProbed, keysRecovered };
}

async function sendSoftBudgetAlert(
  webhookUrl: string,
  payload: Record<string, unknown>,
  options: {
    readonly allowPrivate: boolean;
    readonly privateCidrs: readonly string[];
    readonly fetchImpl?: typeof fetch | undefined;
  },
): Promise<void> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(webhookUrl);
  } catch {
    return;
  }
  const send = options.fetchImpl;
  await safeFetch(
    parsedUrl,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5_000),
    },
    options.allowPrivate,
    options.privateCidrs,
    send ? (url, init) => send(url, init) : fetch,
  )
    .then((res) => res.body?.cancel().catch(() => undefined))
    .catch(() => undefined);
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
    SELECT id, name, soft_budget_usd_atoms::text, soft_budget_window
    FROM public.channels
    WHERE enabled = true
      AND soft_budget_usd_atoms IS NOT NULL
      AND soft_budget_window IS NOT NULL
    ORDER BY id ASC
  `;
  if (channels.length === 0) {
    return { channelsBudgetChecked: 0, channelsAutoDisabled: 0, disabledChannelIds: [] };
  }

  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);
  const monthStartUtc = `${todayUtc.slice(0, 7)}-01`;
  const disabledChannelIds: string[] = [];

  for (const channel of channels) {
    const budget = BigInt(channel.soft_budget_usd_atoms);
    const startDay = channel.soft_budget_window === "DAILY" ? todayUtc : monthStartUtc;
    const [sumRow] = await db<SpendSumRow[]>`
      SELECT coalesce(sum(supplier_cost_usd_atoms), 0)::text AS spent_usd_atoms
      FROM public.usage_daily_rollups
      WHERE channel_id = ${channel.id}::uuid
        AND day >= ${startDay}::date
        AND day <= ${todayUtc}::date
    `;
    const spent = BigInt(sumRow?.spent_usd_atoms ?? "0");
    if (spent < budget) continue;

    const reason = `soft_budget_exceeded:${channel.soft_budget_window}:${spent.toString()}/${budget.toString()}`;
    const updated = await db<{ id: string }[]>`
      UPDATE public.channels
      SET enabled = false, auto_disabled_reason = ${reason}
      WHERE id = ${channel.id}::uuid AND enabled = true
      RETURNING id
    `;
    if (updated.length === 0) continue;

    disabledChannelIds.push(channel.id);
    const auditId = fastUuidV7();
    await db`
      INSERT INTO public.admin_audit_logs (id, actor_user_id, action, target_type, target_id, payload)
      VALUES (
        ${auditId}::uuid,
        NULL,
        'channel.soft_budget_disabled',
        'channel',
        ${channel.id},
        ${db.json({
          channel_name: channel.name,
          window: channel.soft_budget_window,
          spent_usd_atoms: spent.toString(),
          soft_budget_usd_atoms: budget.toString(),
        })}
      )
    `;

    if (options.alertWebhookUrl) {
      await sendSoftBudgetAlert(
        options.alertWebhookUrl,
        {
          event: "channel.soft_budget_disabled",
          channel_id: channel.id,
          channel_name: channel.name,
          window: channel.soft_budget_window,
          spent_usd_atoms: spent.toString(),
          soft_budget_usd_atoms: budget.toString(),
          occurred_at: now.toISOString(),
        },
        {
          allowPrivate: options.allowPrivateUpstream ?? false,
          privateCidrs: options.privateUpstreamCidrs ?? [],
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

export async function runChannelHealthJob(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<ChannelHealthJobSummary> {
  const [probe, budget] = await Promise.all([
    probeCooledDownKeys(db, options),
    checkChannelSoftBudgets(db, options),
  ]);
  return {
    keysProbed: probe.keysProbed,
    keysRecovered: probe.keysRecovered,
    channelsBudgetChecked: budget.channelsBudgetChecked,
    channelsAutoDisabled: budget.channelsAutoDisabled,
    disabledChannelIds: budget.disabledChannelIds,
  };
}
