import { fastUuidV7, type ChannelHealthEventKind, type ChannelRoutingPolicy } from "@gateway/db";
import { parseJsonField } from "@gateway/kernel";
import {
  buildChannelProbeSpec,
  fetchProviderBalance,
  testChannelConnection,
} from "@gateway/providers";
import { decryptWithKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import type { ChannelHealthJobOptions } from "./channel-health-job.ts";

type CooledKeyRow = {
  key_id: string;
  channel_id: string;
  encrypted_secret: string;
  cooldown_until: string;
  consecutive_failures?: number | string | null;
  provider_preset: string;
  base_url: string;
  routing_policy: ChannelRoutingPolicy | string | null;
};

type BalanceRefreshCandidateRow = {
  channel_id: string;
  provider_preset: string;
  base_url: string;
  routing_policy: ChannelRoutingPolicy | string | null;
  key_id: string;
  encrypted_secret: string;
};

const DEFAULT_BALANCE_REFRESH_INTERVAL_MS = 5 * 60_000;

export function asJsonParam(db: SQL, value: Record<string, unknown>): unknown {
  return typeof db.json === "function" ? db.json(value) : value;
}

export function parsePolicy(raw: ChannelRoutingPolicy | string | null): Record<string, unknown> {
  const parsed = parseJsonField<unknown>(raw, null);
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

export function computeProbeBackoffSeconds(consecutiveFailures: number): number {
  const safe = Number.isFinite(consecutiveFailures)
    ? Math.max(0, Math.trunc(consecutiveFailures))
    : 0;
  return Math.max(60, Math.min(1_800, 30 * 2 ** Math.min(safe, 6)));
}

export async function insertChannelHealthEvent(
  db: SQL,
  entry: {
    readonly channelId: string;
    readonly channelKeyId?: string | null | undefined;
    readonly eventType: ChannelHealthEventKind;
    readonly httpStatus?: number | null | undefined;
    readonly latencyMs?: number | null | undefined;
    readonly errorCode?: string | null | undefined;
    readonly detail?: Record<string, unknown> | undefined;
  },
): Promise<void> {
  await db`
    INSERT INTO public.channel_health_events (
      id, channel_id, channel_key_id, event_type, http_status, latency_ms, error_code, detail
    )
    VALUES (
      ${fastUuidV7()}::uuid, ${entry.channelId}::uuid, ${entry.channelKeyId ?? null}::uuid,
      ${entry.eventType}, ${entry.httpStatus ?? null}, ${entry.latencyMs ?? null},
      ${entry.errorCode ?? null}, ${asJsonParam(db, entry.detail ?? {})}
    )
  `.catch(() => undefined);
}

export async function probeCooledDownKeys(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<{ keysProbed: number; keysRecovered: number }> {
  const rows = await db<CooledKeyRow[]>`
    SELECT
      k.id AS key_id, k.channel_id, k.encrypted_secret, k.consecutive_failures,
      to_char(k.cooldown_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cooldown_until,
      c.provider_preset, c.base_url, c.routing_policy
    FROM public.channel_keys k
    JOIN public.channels c ON c.id = k.channel_id
    WHERE k.enabled = true AND c.enabled = true
      AND k.cooldown_until IS NOT NULL AND k.cooldown_until <= now()
    ORDER BY k.cooldown_until ASC, k.id ASC
    LIMIT 64
  `;
  if (rows.length === 0) return { keysProbed: 0, keysRecovered: 0 };

  const timeoutMs = options.probeTimeoutMs ?? 5_000;
  const nowMs = Date.now();
  let keysProbed = 0;
  let keysRecovered = 0;

  for (const row of rows) {
    const cooldownMs = Date.parse(row.cooldown_until);
    const expired = Number.isFinite(cooldownMs) && cooldownMs <= nowMs;
    let recovered = false;
    let decryptFailed = false;
    let probeAttempted = false;
    let failureCode: string | null = null;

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
        failureCode = "key_decrypt_failed";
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
      if (!decryptFailed && secret !== null) {
        const policy = parsePolicy(row.routing_policy);
        const target = buildChannelProbeSpec({
          providerPreset: row.provider_preset,
          baseUrl: row.base_url,
          routingPolicy: policy,
          secret,
        });
        if (target) {
          probeAttempted = true;
          keysProbed += 1;
          let httpStatus: number | null = null;
          let latencyMs: number | null = null;
          let errorMessage: string | null = null;
          try {
            const probeResult = await testChannelConnection({
              providerPreset: row.provider_preset,
              baseUrl: row.base_url,
              routingPolicy: policy,
              secret,
              allowPrivateUpstream: options.allowPrivateUpstream ?? false,
              privateUpstreamCidrs: options.privateUpstreamCidrs ?? [],
              timeoutMs,
              fetchImpl: options.fetchImpl,
            });
            recovered = probeResult.ok;
            httpStatus = probeResult.http_status;
            latencyMs = probeResult.latency_ms;
            failureCode = probeResult.ok ? null : (probeResult.error_code ?? "probe_failed");
            errorMessage = probeResult.error_message;
          } catch (error) {
            recovered = false;
            failureCode = "probe_blocked";
            errorMessage = error instanceof Error ? error.message : String(error);
          }
          await insertChannelHealthEvent(db, {
            channelId: row.channel_id,
            channelKeyId: row.key_id,
            eventType: recovered ? "PROBE_OK" : "PROBE_FAIL",
            httpStatus,
            latencyMs,
            errorCode: failureCode,
            detail: { source: "worker_probe", recovered, error_message: errorMessage },
          });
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
        WHERE id = ${row.key_id}::uuid AND cooldown_until = ${row.cooldown_until}::timestamptz
        RETURNING id
      `;
      if (updated.length > 0) keysRecovered += 1;
    } else if (decryptFailed || probeAttempted) {
      const backoffSec = computeProbeBackoffSeconds(Number(row.consecutive_failures ?? 0));
      await db`
        UPDATE public.channel_keys
        SET
          cooldown_until = now() + make_interval(secs => ${backoffSec}),
          consecutive_failures = consecutive_failures + 1,
          last_error_code = ${failureCode ?? "probe_failed"}
        WHERE id = ${row.key_id}::uuid AND cooldown_until = ${row.cooldown_until}::timestamptz
      `;
    }
  }

  if (keysRecovered > 0) await options.invalidateConfig?.("channel_keys_recovered");
  return { keysProbed, keysRecovered };
}

async function persistBalanceErrorSnapshot(
  db: SQL,
  channelId: string,
  errorMessage: string,
): Promise<void> {
  const snapshot: Record<string, unknown> = {
    status: "error",
    balances: [],
    currency: null,
    balance: null,
    checked_at: new Date().toISOString(),
    error_message: errorMessage.slice(0, 500),
  };
  await db`
    UPDATE public.channels
    SET upstream_balance_snapshot = ${asJsonParam(db, snapshot)}
    WHERE id = ${channelId}::uuid
  `;
}

export async function refreshChannelBalances(
  db: SQL,
  options: ChannelHealthJobOptions,
): Promise<number> {
  if (!options.keyring) return 0;
  const intervalSec = Math.max(
    1,
    Math.trunc((options.balanceRefreshIntervalMs ?? DEFAULT_BALANCE_REFRESH_INTERVAL_MS) / 1000),
  );
  const candidates = await db<BalanceRefreshCandidateRow[]>`
    SELECT c.id AS channel_id, c.provider_preset, c.base_url, c.routing_policy, k.id AS key_id, k.encrypted_secret
    FROM public.channels c
    JOIN LATERAL (
      SELECT id, encrypted_secret FROM public.channel_keys
      WHERE channel_id = c.id AND enabled = true
      ORDER BY weight DESC, created_at ASC LIMIT 1
    ) k ON true
    WHERE c.enabled = true
      AND (
        c.upstream_balance_snapshot IS NULL
        OR (c.upstream_balance_snapshot ->> 'checked_at') IS NULL
        OR (
          coalesce(c.upstream_balance_snapshot ->> 'status', '') <> 'unsupported'
          AND (c.upstream_balance_snapshot ->> 'checked_at')::timestamptz <= now() - make_interval(secs => ${intervalSec})
        )
        OR (
          (c.upstream_balance_snapshot ->> 'status') = 'unsupported'
          AND (c.upstream_balance_snapshot ->> 'checked_at')::timestamptz <= now() - interval '24 hours'
        )
      )
    ORDER BY COALESCE((c.upstream_balance_snapshot ->> 'checked_at')::timestamptz, to_timestamp(0)) ASC, c.id ASC
    LIMIT 32
  `;
  if (candidates.length === 0) return 0;

  let refreshed = 0;
  for (const row of candidates) {
    let secret: string;
    try {
      secret = decryptWithKeyring(
        row.encrypted_secret,
        options.keyring,
        `channel_key:${row.channel_id}:${row.key_id}`,
      );
    } catch {
      await persistBalanceErrorSnapshot(db, row.channel_id, "Channel key decryption failed");
      continue;
    }
    try {
      const snapshot = await fetchProviderBalance({
        providerPreset: row.provider_preset,
        baseUrl: row.base_url,
        routingPolicy: parsePolicy(row.routing_policy),
        secret,
        allowPrivateUpstream: options.allowPrivateUpstream ?? false,
        privateUpstreamCidrs: options.privateUpstreamCidrs ?? [],
        timeoutMs: options.probeTimeoutMs ?? 5_000,
        fetchImpl: options.fetchImpl,
      });
      await db`
        UPDATE public.channels
        SET upstream_balance_snapshot = ${asJsonParam(db, snapshot as unknown as Record<string, unknown>)}
        WHERE id = ${row.channel_id}::uuid
      `;
      refreshed += 1;
    } catch (error) {
      await persistBalanceErrorSnapshot(
        db,
        row.channel_id,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  return refreshed;
}
