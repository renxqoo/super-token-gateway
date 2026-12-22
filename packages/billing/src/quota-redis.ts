import type { ApiKeySpendWindow } from "@gateway/db";
import { RedisClient } from "bun";
import { BILLING_LUA_SCRIPTS, type BillingLuaScriptName } from "./lua-scripts.ts";
import * as B from "./types.ts";

export type RedisQuotaGuardOptions = Partial<
  Record<"keyPrefix" | "defaultGwId", string | undefined>
> &
  Partial<Record<"defaultHoldTtlMs" | "connectionTimeoutMs", number | undefined>> & {
    ownsClient?: boolean | undefined;
  };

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
  const client =
    typeof redisUrlOrClient === "string"
      ? new RedisClient(redisUrlOrClient, {
          connectionTimeout: opts?.connectionTimeoutMs ?? 2000,
          enableOfflineQueue: false,
          enableAutoPipelining: true,
          autoReconnect: true,
          maxRetries: 2,
        })
      : redisUrlOrClient;

  let connP: Promise<void> | null = null;
  let closed = false;
  const send = async (cmd: string, args: readonly (string | number)[]): Promise<unknown> => {
    if (closed) throw new B.QuotaUnavailableError("Redis quota client is closed");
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
    n: BillingLuaScriptName,
    keys: readonly string[],
    args: readonly (string | number)[],
  ) => B.toNum(await runLua(n, keys, args), n) === 1;
  const actK = `${p}:holds:active_orgs`;
  const epK = `${p}:config:epoch`;
  const orgK = (id: string) => [
    `${p}:quota:org:${id}`,
    `${p}:holds:meta:${id}`,
    `${p}:holds:exp:${id}`,
    actK,
  ];
  const orgArgs = (b: B.HydratedOrgBalance) => [
    `${b.exactAvailAtoms}`,
    `${b.balanceVersion}`,
    `${Math.trunc(b.hydratedAsOfMs)}`,
    b.frozenDebt ? "1" : "0",
    `${Math.trunc(b.nextExpiryMs)}`,
  ];

  const memberArgs = (m: B.HydratedMemberAllocation) => [
    `${m.allocatedAtoms}`,
    `${m.spentAtoms}`,
    `${m.allocationVersion}`,
    `${Math.trunc(m.expiresAtMs)}`,
    m.revoked ? "1" : "0",
  ];

  function syncSettleCall(req: B.SyncSettleRequest): Promise<unknown> {
    B.assertNoPipe(req.organizationId, "organizationId");
    B.assertNoPipe(req.requestId, "requestId");
    B.assertLuaSafeAtoms(req.orgBalance.exactAvailAtoms, "exactAvailAtoms");
    const ks = req.keySpend ?? null;
    if (ks) B.assertKeySpend(ks);
    const ma = req.memberAllocation ?? null;
    if (ma) B.assertMemberAllocation(ma);
    const ka = ks
      ? [
          ks.apiKeyId,
          ks.windowKey,
          `${ks.spentAtoms}`,
          `${ks.spendVersion}`,
          `${B.resolveWindowExpireSec(ks.windowKey, req.keySpendWindow)}`,
        ]
      : ["", "", "0", "-1", "0"];
    const mArgs = ma ? [ma.userId, ...memberArgs(ma)] : [];
    return runLua("SYNC_SETTLE", orgK(req.organizationId), [
      p,
      req.organizationId,
      req.requestId,
      ...orgArgs(req.orgBalance),
      ...ka,
      ...mArgs,
    ]);
  }
  const parseSync = (raw: unknown, hasMember: boolean): B.SyncSettleResult => {
    const a = Array.isArray(raw) ? raw : [];
    const base: B.SyncSettleResult = {
      released: B.toNum(a[0] ?? 0, "r") === 1,
      orgUpdated: B.toNum(a[1] ?? 0, "o") === 1,
      keyUpdated: B.toNum(a[2] ?? 0, "k") === 1,
    };
    if (hasMember) base.memberUpdated = B.toNum(a[3] ?? 0, "m") === 1;
    return base;
  };

  const syncBalance = (s: B.HydratedOrgBalance) => {
    B.assertLuaSafeAtoms(s.exactAvailAtoms, "exactAvailAtoms");
    return luaFlag("HYDRATE_IF_NEWER", [`${p}:quota:org:${s.organizationId}`], orgArgs(s));
  };

  return {
    async reserve(req: B.ReserveRequest): Promise<B.ReserveResult> {
      const n = B.normalizeReserveRequest(req, defTtl, defGw, req.nowMs ?? Date.now());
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
      ].map(String);
      const reply = await runLua("RESERVE", keys, args);
      if (!Array.isArray(reply) || reply.length < 4)
        throw new B.QuotaUnavailableError("Bad RESERVE reply");
      const [st, det] = [String(reply[0]), String(reply[1] ?? "")];
      const [nowMs, configEpoch] = [B.toNum(reply[2], "nowMs"), B.toNum(reply[3], "ep")];
      if (st === "OK") {
        const lease = n.toLease(det || null, nowMs, configEpoch, B.toBigInt(reply[4] ?? "0", "v"));
        return { status: "OK", nowMs, configEpoch, lease };
      }
      if (st === "CACHE_MISS" || st === "STALE_EXPIRY") return { status: st, nowMs, configEpoch };
      if (st === "KEY_CACHE_MISS") return { status: st, windowKey: det, nowMs, configEpoch };
      if (st === "MEMBER_CACHE_MISS") return { status: st, memberUserId: det, nowMs, configEpoch };
      return { status: "REJECT", reason: det as B.ReserveRejectReason, nowMs, configEpoch };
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
      const reply = await runLua(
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
    renewHold: (orgId, reqId, ttlMs = defTtl) =>
      luaFlag(
        "RENEW_HOLD",
        [`${p}:holds:meta:${orgId}`, `${p}:holds:exp:${orgId}`],
        [reqId, `${Math.trunc(ttlMs)}`],
      ),
    releaseHold: (orgId, reqId) => luaFlag("RELEASE_HOLD", orgK(orgId), [p, orgId, reqId]),
    syncSettle: async (req) => parseSync(await syncSettleCall(req), Boolean(req.memberAllocation)),
    async syncSettleBatch(reqs) {
      if (!reqs.length) return [];
      const settled = await Promise.allSettled(
        reqs.map((r) =>
          Promise.resolve()
            .then(() => syncSettleCall(r))
            .then((raw) => parseSync(raw, Boolean(r.memberAllocation))),
        ),
      );
      const failed = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (failed) throw failed.reason;
      return settled.map((r) => (r as PromiseFulfilledResult<B.SyncSettleResult>).value);
    },
    syncBalance,
    hydrateOrg: syncBalance,
    hydrateKey: (s: B.HydratedKeySpend, win?: ApiKeySpendWindow) => {
      B.assertKeySpend(s);
      return luaFlag(
        "HYDRATE_KEY_IF_NEWER",
        [`${p}:quota:key:${s.apiKeyId}:${s.windowKey}`],
        [`${s.spentAtoms}`, `${s.spendVersion}`, `${B.resolveWindowExpireSec(s.windowKey, win)}`],
      );
    },
    hydrateMemberAllocation: (s: B.HydratedMemberAllocation) => {
      B.assertMemberAllocation(s);
      return luaFlag(
        "HYDRATE_MEMBER_IF_NEWER",
        [`${p}:quota:member:${s.organizationId}:${s.userId}`],
        memberArgs(s),
      );
    },
    syncMemberAllocation: (s: B.HydratedMemberAllocation) => {
      B.assertMemberAllocation(s);
      return luaFlag(
        "SYNC_MEMBER_ALLOCATION",
        [`${p}:quota:member:${s.organizationId}:${s.userId}`],
        memberArgs(s),
      );
    },
    heartbeat: async (gwId, ttlSec = B.DEFAULT_GATEWAY_HEARTBEAT_TTL_SEC) => {
      B.assertNoPipe(gwId, "gwId");
      await send("SET", [`${p}:gw:alive:${gwId}`, "1", "EX", Math.max(1, Math.trunc(ttlSec))]);
    },
    async sweepOrphanHolds(sweepOpts) {
      const raw = await send("SMEMBERS", [actK]);
      const ids = Array.isArray(raw) ? raw.map(String) : [];
      if (!ids.length) return { orgsScanned: 0, holdsSwept: 0 };
      const grace = String(
        Math.max(
          0,
          Math.trunc(sweepOpts?.deadGraceMs ?? B.DEFAULT_GATEWAY_HEARTBEAT_TTL_SEC * 1000),
        ),
      );
      const counts = await Promise.all(
        ids.map((id) => runLua("SWEEP_EXPIRED", orgK(id), [p, id, grace])),
      );
      return {
        orgsScanned: ids.length,
        holdsSwept: counts.reduce<number>((s, c) => s + B.toNum(c, "sw"), 0),
      };
    },
    publishConfigEpoch: async () => B.toNum(await send("INCR", [epK]), "ep"),
    getConfigEpoch: async () => {
      const r = await send("GET", [epK]);
      return r === null || r === undefined ? 0 : B.toNum(r, "ep");
    },
    revokeKeyTombstone: async (h, ttlSec) => {
      await send(
        "SET",
        ttlSec !== undefined && ttlSec > 0
          ? [`${p}:key:revoked:${h}`, "1", "EX", Math.trunc(ttlSec)]
          : [`${p}:key:revoked:${h}`, "1"],
      );
    },
    clearKeyTombstone: async (h) => {
      await send("DEL", [`${p}:key:revoked:${h}`]);
    },
    isKeyRevoked: async (h) => B.toNum(await send("EXISTS", [`${p}:key:revoked:${h}`]), "rv") === 1,
    async inspectOrgState(orgId) {
      const [h, cnt] = await Promise.all([
        send("HGETALL", [`${p}:quota:org:${orgId}`]),
        send("HLEN", [`${p}:holds:meta:${orgId}`]),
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
      const f = asMap(await send("HGETALL", [`${p}:quota:key:${apiKeyId}:${windowKey}`]));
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
      const f = asMap(await send("HGETALL", [`${p}:quota:member:${orgId}:${userId}`]));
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
      const r = await send("SMEMBERS", [actK]);
      return Array.isArray(r) ? r.map(String).sort() : [];
    },
    ping: async () =>
      send("PING", [])
        .then((r) => r === "PONG")
        .catch(() => false),
    close: async () => {
      closed = true;
      if (owns) client.close();
    },
  };
}
