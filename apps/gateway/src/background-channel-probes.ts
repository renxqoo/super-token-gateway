import type { SQL } from "bun";
import {
  claimBackgroundChannelProbe,
  completeBackgroundChannelProbe,
  type createSupplierAccountingRepository,
} from "@gateway/ledger";
import { probeChannelConnectivity } from "./channel-probe.ts";
import { observeProviderBalance } from "./provider-balance.ts";
import { recoveryTargets, runRouteRecoveryProbes } from "./route-recovery-probe.ts";
import type { InternalApiDeps } from "./internal-route-types.ts";

export function createBackgroundChannelProbes(
  deps: Required<
    Pick<
      InternalApiDeps,
      | "config"
      | "snapshot"
      | "transport"
      | "vertexTokens"
      | "router"
      | "healthCollector"
      | "routeQuarantine"
      | "wasmExecutor"
    >
  > & { db: SQL; accountingObservations: ReturnType<typeof createSupplierAccountingRepository> },
) {
  const {
    db,
    config,
    snapshot,
    transport,
    vertexTokens,
    router,
    healthCollector,
    routeQuarantine,
    wasmExecutor,
    accountingObservations,
  } = deps;
  const probeLastAttemptAt = new Map<string, number>();

  async function runBackgroundChannelProbes(signal: AbortSignal): Promise<number> {
    if (!snapshot.isLoaded()) return 0;
    if (!signal.aborted) {
      const balances = await accountingObservations.claimBalanceObservations(4);
      await Promise.allSettled(
        balances.map((sample) =>
          observeProviderBalance(
            { config, snapshot, transport },
            accountingObservations,
            sample.account_id,
            sample.channel_id,
            signal,
            sample.attempted_at.toISOString(),
            sample,
          ),
        ),
      );
    }
    const snap = snapshot.get();
    const nowMs = Date.now();
    let probed = await runRouteRecoveryProbes(
      {
        config,
        snapshot,
        transport,
        vertexTokens,
        healthCollector,
        routeQuarantine,
        wasmExecutor,
      },
      signal,
    );
    const dueOrder = router
      .snapshot()
      .sort(
        (left, right) =>
          (probeLastAttemptAt.get(left.channel_id) ?? 0) -
          (probeLastAttemptAt.get(right.channel_id) ?? 0),
      );
    for (const live of dueOrder) {
      if (signal.aborted) break;
      const recoveryVersion = router.probeRecoveryVersion(live.channel_id);
      if (recoveryVersion === undefined) {
        continue;
      }
      const ch = snap.channels.get(live.channel_id);
      if (ch?.state !== "ACTIVE" || snap.accounts.get(ch.account_id)?.state !== "ACTIVE") {
        probeLastAttemptAt.delete(live.channel_id);
        continue;
      }
      const override = snap.channelRuntimeOverrides?.get(ch.id);
      if (
        override?.mode === "DRAINED" &&
        (!override.expires_at || Date.parse(override.expires_at) > nowMs)
      ) {
        continue;
      }
      const probeCfg =
        ch.routing_policy?.health_probe &&
        typeof ch.routing_policy.health_probe === "object" &&
        !Array.isArray(ch.routing_policy.health_probe)
          ? (ch.routing_policy.health_probe as Record<string, unknown>)
          : undefined;
      if (probeCfg?.enabled === false) {
        continue;
      }
      const intervalMs =
        typeof probeCfg?.interval_ms === "number" && probeCfg.interval_ms >= 5_000
          ? probeCfg.interval_ms
          : 30_000;
      const timeoutMs =
        typeof probeCfg?.timeout_ms === "number" && probeCfg.timeout_ms >= 500
          ? probeCfg.timeout_ms
          : 5_000;
      const successThreshold =
        typeof probeCfg?.success_threshold === "number" && probeCfg.success_threshold >= 1
          ? Math.floor(probeCfg.success_threshold)
          : 1;
      const mode =
        probeCfg?.mode === "chat_minimal" || probeCfg?.mode === "models" ? probeCfg.mode : "models";
      const leaseMs = Math.max(intervalMs, timeoutMs);
      const dueCheckStartedAt = performance.now();
      const version = `${ch.config_revision}:${recoveryVersion}`;
      const currentRecovery = () =>
        router.probeRecoveryVersion(ch.id) === recoveryVersion &&
        snapshot.get().channels.get(ch.id)?.config_revision === ch.config_revision;
      const claim =
        mode === "chat_minimal"
          ? await claimBackgroundChannelProbe(db, ch.id, leaseMs, version)
          : undefined;
      if ((mode === "chat_minimal" && !claim) || signal.aborted) continue;
      if (!claim && Date.now() - (probeLastAttemptAt.get(ch.id) ?? 0) < intervalMs) continue;
      const budgetMs = claim
        ? Math.floor(leaseMs - (performance.now() - dueCheckStartedAt))
        : timeoutMs;
      if (budgetMs <= 0 || !currentRecovery()) continue;
      probeLastAttemptAt.set(ch.id, Date.now());
      const target =
        mode === "chat_minimal"
          ? [...recoveryTargets(snap, ch.id)].find(
              (item) =>
                (item.operation === "chat" ||
                  item.operation === "messages" ||
                  item.operation === "responses" ||
                  item.operation === "gemini") &&
                (!probeCfg?.upstream_model ||
                  probeCfg.upstream_model === item.route.upstream_model),
            )
          : undefined;
      const res = await probeChannelConnectivity(
        {
          config,
          snapshot,
          transport,
          vertexTokens,
          router,
          healthCollector,
          wasmExecutor,
        },
        ch.id,
        {
          mode,
          operation: target?.operation,
          timeout_ms: Math.min(timeoutMs, budgetMs),
          recover_on_success: false,
        },
        signal,
        target?.route,
      );
      if (!signal.aborted) probed++;
      if (!claim) continue;
      const success = !signal.aborted && currentRecovery() && res.status === 200 && res.recoverable;
      const recovered = await completeBackgroundChannelProbe(
        db,
        ch.id,
        claim,
        success,
        successThreshold,
      );
      if (recovered && !signal.aborted && currentRecovery())
        router.markProbeRecovered(ch.id, 60_000);
    }
    return probed;
  }
  return runBackgroundChannelProbes;
}
