import type { ApiKeySpendWindow } from "@gateway/db";
import { RedisClient } from "bun";
import { createEscrowLeaseManager } from "./escrow-lease.ts";
import { BILLING_LUA_SCRIPTS, type BillingLuaScriptName } from "./lua-scripts.ts";
import {
  type NormalizedReserve,
  buildReserveBatchArgs,
  buildSingleSyncArgs,
  memberAllocationArgs,
  orgBalanceArgs,
  parseReserveReply,
  parseSingleSyncReply,
  runOrgSyncSettleBatch,
  runRenewHoldBatch,
  validateSyncSettleRequest,
} from "./quota-redis-batch.ts";
import * as B from "./types.ts";

export type RedisQuotaGuardOptions = Partial<
  Record<"keyPrefix" | "defaultGwId", string | undefined>
> &
  Partial<
    Record<
      | "defaultHoldTtlMs"
      | "connectionTimeoutMs"
      | "escrowWarmupCount"
      | "escrowIdleReleaseMs"
      | "escrowTtlMs",
      number | undefined
    >
  > & {
    ownsClient?: boolean | undefined;
    enableEscrowLeases?: boolean | undefined;
  };

const RESERVE_BATCH_MAX = 64;
const SWEEP_SLICE_LIMIT = 256;
const SWEEP_MAX_SLICES_PER_ORG = 512;

const toErr = (e: unknown, ctx: string) =>
  e instanceof B.QuotaUnavailableError
    ? e
    : new B.QuotaUnavailableError(`${ctx}: ${e instanceof Error ? e.message : String(e)}`, {
        cause: e,
      });

function asMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  if (Array.isArray(raw)) {
    for (let i = 0; i + 1 < raw.length; i += 2) out[String(raw[i])] = String(raw[i + 1]);
    return out;
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>))
    if (v !== null && v !== undefined) out[k] = String(v);
  return out;
}

type SocketChannel = {
  send: (cmd: string, args: readonly (string | number)[]) => Promise<unknown>;
  runLua: (
    name: BillingLuaScriptName,
    keys: readonly string[],
    args: readonly (string | number)[],
  ) => Promise<unknown>;
  luaFlag: (
    name: BillingLuaScriptName,
    keys: readonly string[],
    args: readonly (string | number)[],
  ) => Promise<boolean>;
};

function createSocketChannel(client: RedisClient, isClosed: () => boolean): SocketChannel {
  let connP: Promise<void> | null = null;
  const send = async (cmd: string, args: readonly (string | number)[]): Promise<unknown> => {
    if (isClosed()) throw new B.QuotaUnavailableError("Redis quota client is closed");
    if (!client.connected) {
      if (!connP)
        connP = client.connect().finally(() => {
          connP = null;
        });
      try {
        await connP;
      } catch (e) {
        throw toErr(e, "Redis connect");
      }
    }
    try {
      return (await client.send(cmd, args)) as unknown;
    } catch (e) {
      throw toErr(e, `Redis ${cmd}`);
    }
  };
  const runLua = async (
    name: BillingLuaScriptName,
    keys: readonly string[],
    args: readonly (string | number)[],
  ): Promise<unknown> => {
    const def = BILLING_LUA_SCRIPTS[name];
    try {
      return await send("EVALSHA", [def.sha1, keys.length, ...keys, ...args]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (!msg.includes("NOSCRIPT")) throw toErr(e, name);
      return send("EVAL", [def.source, keys.length, ...keys, ...args]);
    }
  };
  const luaFlag = async (
    name: BillingLuaScriptName,
    keys: readonly string[],
    args: readonly (string | number)[],
  ) => B.toNum(await runLua(name, keys, args), name) === 1;
  return { send, runLua, luaFlag };
}

type PendingReserve = {
  req: B.ReserveRequest;
  n: NormalizedReserve;
  revGen: number;
  resolve: (r: B.ReserveResult) => void;
  reject: (e: unknown) => void;
};

export function createRedisQuotaGuard(
  redisUrlOrClient: string | RedisClient,
  opts?: RedisQuotaGuardOptions,
): B.QuotaGuard {
  const p = opts?.keyPrefix ?? B.DEFAULT_KEY_PREFIX;
  const defTtl = opts?.defaultHoldTtlMs ?? B.DEFAULT_HOLD_TTL_MS;
  const defGw = opts?.defaultGwId ?? "";
  B.assertNoPipe(p, "keyPrefix");
  B.assertNoPipe(defGw, "defaultGwId");
  const owns = opts?.ownsClient ?? typeof redisUrlOrClient === "string";
  const clientOpts = {
    connectionTimeout: opts?.connectionTimeoutMs ?? 2000,
    enableOfflineQueue: false,
    enableAutoPipelining: true,
    autoReconnect: true,
    maxRetries: 2,
  };
  const admitClient =
    typeof redisUrlOrClient === "string"
      ? new RedisClient(redisUrlOrClient, clientOpts)
      : redisUrlOrClient;
  const settleClient =
    typeof redisUrlOrClient === "string"
      ? new RedisClient(redisUrlOrClient, clientOpts)
      : redisUrlOrClient;

  let closed = false;
  const isClosed = () => closed;
  const admitCh = createSocketChannel(admitClient, isClosed);
  const settleCh =
    settleClient === admitClient ? admitCh : createSocketChannel(settleClient, isClosed);

  const actK = `${p}:holds:active_orgs`;
  const epK = `${p}:config:epoch`;
  const orgK = (id: string) => [
    `${p}:quota:org:${id}`,
    `${p}:holds:meta:${id}`,
    `${p}:holds:exp:${id}`,
    actK,
  ];

  const isUrl = typeof redisUrlOrClient === "string";
  const escrowEnabled = isUrl
    ? opts?.enableEscrowLeases !== false
    : opts?.enableEscrowLeases === true;
  const dupFn =
    !isUrl && typeof (redisUrlOrClient as { duplicate?: unknown }).duplicate === "function"
      ? () => redisUrlOrClient.duplicate()
      : undefined;
  const escrow = escrowEnabled
    ? createEscrowLeaseManager({
        prefix: p,
        redisUrl: isUrl ? redisUrlOrClient : null,
        duplicateSubClient: dupFn,
        defaultGwId: defGw,
        warmupCount: opts?.escrowWarmupCount ?? 24,
        idleReleaseMs: opts?.escrowIdleReleaseMs ?? 150,
        leaseTtlMs: opts?.escrowTtlMs ?? 10_000,
        connectionTimeoutMs: opts?.connectionTimeoutMs ?? 2000,
        admitRunLua: admitCh.runLua,
        settleRunLua: settleCh.runLua,
        settleLuaFlag: settleCh.luaFlag,
        orgKeys: orgK,
        epochKey: epK,
        isClosed,
      })
    : null;

  const pendingReserves = new Map<string, PendingReserve[]>();

  const runSingleReserve = async (
    req: B.ReserveRequest,
    n: NormalizedReserve,
    revGen: number,
  ): Promise<B.ReserveResult> => {
    const keys = [...orgK(n.orgId), epK, req.keyHash ? `${p}:key:revoked:${req.keyHash}` : ""];
    const args = [
      p,
      n.orgId,
      n.requestId,
      n.apiKeyId,
      n.gwId,
      n.maxEst,
      n.minBal,
      n.ttlMs,
      n.orgMaxConc,
      n.keyMaxConc,
      n.rpmLimit,
      n.tpmLimit,
      n.estTokens,
      n.spendLimit ?? -1n,
      n.explicitWindowKey ? n.windowKey : "",
      n.explicitWindowKey ? n.winExpSec : 0,
      n.spendWindow ?? "",
      n.memberUserId,
      n.modelId,
      n.orgRpmLimit,
      n.orgTpmLimit,
      n.orgModelMaxConc,
      n.orgModelRpmLimit,
      n.orgModelTpmLimit,
      n.keyModelMaxConc,
      n.keyModelRpmLimit,
      n.keyModelTpmLimit,
    ].map(String);
    const parsed = parseReserveReply(await admitCh.runLua("RESERVE", keys, args), n);
    escrow?.noteDirectReserveResult(req, parsed, revGen);
    return parsed;
  };

  const flushOrgReserves = (orgId: string) => {
    const list = pendingReserves.get(orgId);
    if (!list || list.length === 0) return;
    pendingReserves.delete(orgId);
    if (list.length === 1) {
      const only = list[0]!;
      runSingleReserve(only.req, only.n, only.revGen).then(only.resolve, only.reject);
      return;
    }
    for (let off = 0; off < list.length; off += RESERVE_BATCH_MAX) {
      const slice = list.slice(off, off + RESERVE_BATCH_MAX);
      if (slice.length === 1) {
        const only = slice[0]!;
        runSingleReserve(only.req, only.n, only.revGen).then(only.resolve, only.reject);
        continue;
      }
      const keys = [...orgK(orgId), epK];
      const args = buildReserveBatchArgs(p, orgId, slice);
      admitCh.runLua("RESERVE_BATCH", keys, args).then(
        (raw) => {
          if (!Array.isArray(raw) || raw.length !== slice.length) {
            const err = new B.QuotaUnavailableError("Bad RESERVE_BATCH reply");
            for (const ent of slice) ent.reject(err);
            return;
          }
          for (let i = 0; i < slice.length; i++) {
            try {
              const parsed = parseReserveReply(raw[i], slice[i]!.n);
              escrow?.noteDirectReserveResult(slice[i]!.req, parsed, slice[i]!.revGen);
              slice[i]!.resolve(parsed);
            } catch (e) {
              slice[i]!.reject(e);
            }
          }
        },
        (e) => {
          for (const ent of slice) ent.reject(e);
        },
      );
    }
  };

  const enqueueDirectReserve = (
    req: B.ReserveRequest,
    n: NormalizedReserve,
  ): Promise<B.ReserveResult> => {
    const revGen = escrow?.getKeyRevocationGen() ?? 0;
    return new Promise<B.ReserveResult>((resolve, reject) => {
      let list = pendingReserves.get(n.orgId);
      if (!list) {
        list = [];
        pendingReserves.set(n.orgId, list);
        queueMicrotask(() => flushOrgReserves(n.orgId));
      }
      list.push({ req, n, revGen, resolve, reject });
    });
  };

  const syncBalance = async (s: B.HydratedOrgBalance) => {
    B.assertLuaSafeAtoms(s.exactAvailAtoms, "exactAvailAtoms");
    const updated = await settleCh.luaFlag(
      "HYDRATE_IF_NEWER",
      [`${p}:quota:org:${s.organizationId}`],
      [...orgBalanceArgs(s), `${p}:org:invalidate`, s.organizationId],
    );
    if (escrow) await escrow.onOrgSnapshot(s);
    return updated;
  };

  return {
    reserve(req: B.ReserveRequest): Promise<B.ReserveResult> {
      let n: NormalizedReserve;
      try {
        n = B.normalizeReserveRequest(req, defTtl, defGw, req.nowMs ?? Date.now());
      } catch (e) {
        return Promise.reject(e);
      }
      if (escrow) {
        const nowMs = Date.now();
        const fast = escrow.tryReserveSync(req, n, nowMs);
        if (fast) return Promise.resolve(fast);
        if (escrow.isEligible(req, n, nowMs)) {
          return escrow
            .acquireAndReserve(req, n)
            .then((res) => res ?? enqueueDirectReserve(req, n));
        }
      }
      return enqueueDirectReserve(req, n);
    },
    async topUpHold(
      orgId: string,
      requestId: string,
      deltaAtoms: bigint,
      topUpOpts?: B.TopUpHoldOptions,
    ): Promise<B.TopUpHoldResult> {
      B.assertNoPipe(orgId, "orgId");
      B.assertNoPipe(requestId, "requestId");
      B.assertNonNegAtoms(deltaAtoms, "deltaAtoms");
      const minBal = topUpOpts?.minBalanceAtoms ?? 0n;
      B.assertNonNegAtoms(minBal, "minBalanceAtoms");
      const spendLimit = topUpOpts?.spendLimitAtoms ?? null;
      if (spendLimit !== null) B.assertNonNegAtoms(spendLimit, "spendLimitAtoms");
      const local = escrow?.topUpLocalHold(orgId, requestId, deltaAtoms, topUpOpts);
      if (local) return local;
      const reply = await settleCh.runLua(
        "TOP_UP_HOLD",
        [`${p}:quota:org:${orgId}`, `${p}:holds:meta:${orgId}`],
        [
          p,
          orgId,
          requestId,
          `${deltaAtoms}`,
          `${minBal}`,
          spendLimit !== null ? `${spendLimit}` : "-1",
        ],
      );
      if (!Array.isArray(reply) || reply.length < 2)
        throw new B.QuotaUnavailableError("Bad TOP_UP_HOLD reply");
      const [st, det] = [String(reply[0]), String(reply[1] ?? "")];
      if (st === "OK") return { status: "OK", newHoldAtoms: B.toBigInt(det, "newHoldAtoms") };
      return { status: "REJECT", reason: det as B.TopUpHoldRejectReason };
    },
    renewHold: (orgId, reqId, ttlMs = defTtl) => {
      const local = escrow?.renewLocalHold(orgId, reqId, Math.trunc(ttlMs));
      if (local) return local;
      return settleCh.luaFlag(
        "RENEW_HOLD",
        [`${p}:holds:meta:${orgId}`, `${p}:holds:exp:${orgId}`],
        [reqId, `${Math.trunc(ttlMs)}`],
      );
    },
    renewHoldBatch: (items) =>
      escrow
        ? escrow.renewHoldBatch(items, defTtl)
        : runRenewHoldBatch(settleCh.runLua, p, items, defTtl),
    releaseHold: (orgId, reqId) => {
      const local = escrow?.releaseLocalHold(orgId, reqId);
      if (local) return local;
      return settleCh.luaFlag("RELEASE_HOLD", orgK(orgId), [p, orgId, reqId]);
    },
    syncSettle: async (req) => {
      validateSyncSettleRequest(req);
      escrow?.recordCompleted(req.organizationId, 1);
      if (escrow) {
        const escP = escrow.syncSettleOrg(req.organizationId, [{ idx: 0, req }]);
        if (escP) return (await escP).get(0)!;
      }
      const raw = await settleCh.runLua(
        "SYNC_SETTLE",
        orgK(req.organizationId),
        buildSingleSyncArgs(p, req),
      );
      if (escrow) await escrow.onOrgSnapshot(req.orgBalance);
      return parseSingleSyncReply(raw, Boolean(req.memberAllocation));
    },
    async syncSettleBatch(reqs) {
      if (!reqs.length) return [];
      const byOrg = new Map<string, { idx: number; req: B.SyncSettleRequest }[]>();
      for (let i = 0; i < reqs.length; i++) {
        const req = reqs[i]!;
        validateSyncSettleRequest(req);
        let list = byOrg.get(req.organizationId);
        if (!list) {
          list = [];
          byOrg.set(req.organizationId, list);
        }
        list.push({ idx: i, req });
      }
      let firstError: unknown = null;
      let hasError = false;
      const settled = await Promise.allSettled(
        [...byOrg.entries()].map(async ([orgId, entries]) => {
          escrow?.recordCompleted(orgId, entries.length);
          const escP = escrow?.syncSettleOrg(orgId, entries);
          if (escP) return escP;
          const res = await runOrgSyncSettleBatch(settleCh.runLua, p, orgK, orgId, entries);
          if (escrow) {
            let best = entries[0]!.req.orgBalance;
            for (const { req } of entries) {
              if (
                req.orgBalance.balanceVersion > best.balanceVersion ||
                (req.orgBalance.balanceVersion === best.balanceVersion &&
                  req.orgBalance.hydratedAsOfMs > best.hydratedAsOfMs)
              ) {
                best = req.orgBalance;
              }
            }
            await escrow.onOrgSnapshot(best);
          }
          return res;
        }),
      );
      const results = Array.from<B.SyncSettleResult>({ length: reqs.length });
      for (const s of settled) {
        if (s.status === "rejected") {
          if (!hasError) {
            firstError = s.reason;
            hasError = true;
          }
        } else {
          for (const [idx, val] of s.value) results[idx] = val;
        }
      }
      if (hasError) throw firstError;
      return results;
    },
    syncBalance,
    hydrateOrg: syncBalance,
    hydrateKey: (s: B.HydratedKeySpend, win?: ApiKeySpendWindow) => {
      B.assertKeySpend(s);
      return settleCh.luaFlag(
        "HYDRATE_KEY_IF_NEWER",
        [`${p}:quota:key:${s.apiKeyId}:${s.windowKey}`],
        [`${s.spentAtoms}`, `${s.spendVersion}`, `${B.resolveWindowExpireSec(s.windowKey, win)}`],
      );
    },
    hydrateMemberAllocation: (s: B.HydratedMemberAllocation) => {
      B.assertMemberAllocation(s);
      return settleCh.luaFlag(
        "HYDRATE_MEMBER_IF_NEWER",
        [`${p}:quota:member:${s.organizationId}:${s.userId}`],
        memberAllocationArgs(s),
      );
    },
    syncMemberAllocation: (s: B.HydratedMemberAllocation) => {
      B.assertMemberAllocation(s);
      return settleCh.luaFlag(
        "SYNC_MEMBER_ALLOCATION",
        [`${p}:quota:member:${s.organizationId}:${s.userId}`],
        memberAllocationArgs(s),
      );
    },
    heartbeat: async (gwId, ttlSec = B.DEFAULT_GATEWAY_HEARTBEAT_TTL_SEC) => {
      B.assertNoPipe(gwId, "gwId");
      await settleCh.send("SET", [
        `${p}:gw:alive:${gwId}`,
        "1",
        "EX",
        Math.max(1, Math.trunc(ttlSec)),
      ]);
    },
    async sweepOrphanHolds(sweepOpts) {
      const raw = await settleCh.send("SMEMBERS", [actK]);
      const ids = Array.isArray(raw) ? raw.map(String) : [];
      if (!ids.length) return { orgsScanned: 0, holdsSwept: 0 };
      const grace = String(
        Math.max(
          0,
          Math.trunc(sweepOpts?.deadGraceMs ?? B.DEFAULT_GATEWAY_HEARTBEAT_TTL_SEC * 1000),
        ),
      );
      const counts = await Promise.all(
        ids.map(async (id) => {
          let cursor = "0";
          let swept = 0;
          for (let slice = 0; slice < SWEEP_MAX_SLICES_PER_ORG; slice++) {
            const reply = await settleCh.runLua("SWEEP_EXPIRED", orgK(id), [
              p,
              id,
              grace,
              cursor,
              `${SWEEP_SLICE_LIMIT}`,
            ]);
            if (Array.isArray(reply)) {
              swept += B.toNum(reply[0] ?? 0, "sw");
              cursor = String(reply[1] ?? "0");
              if (B.toNum(reply[2] ?? 0, "more") !== 1) break;
            } else {
              swept += B.toNum(reply ?? 0, "sw");
              break;
            }
          }
          return swept;
        }),
      );
      return {
        orgsScanned: ids.length,
        holdsSwept: counts.reduce<number>((s, c) => s + c, 0),
      };
    },
    publishConfigEpoch: async () => {
      const ep = B.toNum(await settleCh.send("INCR", [epK]), "ep");
      escrow?.onConfigInvalidate(ep);
      await settleCh.send("PUBLISH", [`${p}:config:invalidate`, `${ep}`]).catch(() => undefined);
      return ep;
    },
    getConfigEpoch: async () => {
      const r = await admitCh.send("GET", [epK]);
      return r === null || r === undefined ? 0 : B.toNum(r, "ep");
    },
    revokeKeyTombstone: async (h, ttlSec) => {
      await settleCh.send(
        "SET",
        ttlSec !== undefined && ttlSec > 0
          ? [`${p}:key:revoked:${h}`, "1", "EX", Math.trunc(ttlSec)]
          : [`${p}:key:revoked:${h}`, "1"],
      );
      escrow?.onKeyRevoked(h);
      await settleCh.send("PUBLISH", [`${p}:key:revoked`, h]).catch(() => undefined);
    },
    clearKeyTombstone: async (h) => {
      await settleCh.send("DEL", [`${p}:key:revoked:${h}`]);
      escrow?.onKeyUnrevoked(h);
      await settleCh.send("PUBLISH", [`${p}:key:unrevoked`, h]).catch(() => undefined);
    },
    isKeyRevoked: async (h) =>
      B.toNum(await admitCh.send("EXISTS", [`${p}:key:revoked:${h}`]), "rv") === 1,
    async inspectOrgState(orgId) {
      const [h, cnt] = await Promise.all([
        settleCh.send("HGETALL", [`${p}:quota:org:${orgId}`]),
        settleCh.send("HLEN", [`${p}:holds:meta:${orgId}`]),
      ]);
      const f = asMap(h);
      if (!Object.keys(f).length) return null;
      const [bi, nm] = [
        (k: string) => B.toBigInt(f[k] ?? "0", k),
        (k: string) => B.toNum(f[k] ?? "0", k),
      ];
      return {
        organizationId: orgId,
        availAtoms: bi("avail_atoms"),
        reservedAtoms: bi("reserved_atoms"),
        balanceVersion: bi("balance_version"),
        hydratedAsOfMs: nm("hydrated_as_of_ms"),
        frozenDebt: f.frozen_debt === "1",
        nextExpiryMs: nm("next_expiry_ms"),
        inflight: nm("inflight"),
        holdsCount: B.toNum(cnt ?? 0, "c"),
      };
    },
    async inspectKeySpend(apiKeyId, windowKey) {
      const f = asMap(await settleCh.send("HGETALL", [`${p}:quota:key:${apiKeyId}:${windowKey}`]));
      if (!Object.keys(f).length) return null;
      const bi = (k: string) => B.toBigInt(f[k] ?? "0", k);
      return {
        apiKeyId,
        windowKey,
        spentAtoms: bi("spent_atoms"),
        reservedAtoms: bi("reserved_atoms"),
        spendVersion: bi("spend_version"),
      };
    },
    async inspectMemberAllocation(orgId, userId) {
      const f = asMap(await settleCh.send("HGETALL", [`${p}:quota:member:${orgId}:${userId}`]));
      if (!Object.keys(f).length) return null;
      const bi = (k: string) => B.toBigInt(f[k] ?? "0", k);
      const nm = (k: string) => B.toNum(f[k] ?? "0", k);
      return {
        organizationId: orgId,
        userId,
        allocatedAtoms: bi("allocated_atoms"),
        spentAtoms: bi("spent_atoms"),
        reservedAtoms: bi("reserved_atoms"),
        allocationVersion: bi("allocation_version"),
        expiresAtMs: nm("expires_at_ms"),
        revoked: f.revoked === "1",
      };
    },
    listActiveHoldOrgs: async () => {
      const r = await settleCh.send("SMEMBERS", [actK]);
      return Array.isArray(r) ? r.map(String).sort() : [];
    },
    releaseAllEscrowLeases: () => (escrow ? escrow.releaseAllLeases() : Promise.resolve()),
    releaseIdleEscrowLeases: () => (escrow ? escrow.releaseIdleLeases() : Promise.resolve()),
    ping: async () =>
      admitCh
        .send("PING", [])
        .then((r) => r === "PONG")
        .catch(() => false),
    close: async () => {
      if (escrow) await escrow.close().catch(() => undefined);
      closed = true;
      if (owns) {
        admitClient.close();
        if (settleClient !== admitClient) settleClient.close();
      }
    },
  };
}
