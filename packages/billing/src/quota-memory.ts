import type { ApiKeySpendWindow } from "@gateway/db";
import * as B from "./types.ts";

export type MemoryQuotaGuardOptions = {
  now?: (() => number) | undefined;
  defaultHoldTtlMs?: number | undefined;
  defaultGwId?: string | undefined;
};
type OrgEntry = B.QuotaOrgState;
type HoldEntry = {
  holdAtoms: bigint;
  apiKeyId: string;
  windowKey: string;
  memberUserId: string;
  gwId: string;
  createdAtMs: number;
  expiresAtMs: number;
  trackKeyConc: boolean;
};
type KeyEntry = B.QuotaKeySpendState & { expireAtMs: number };
type MemberEntry = B.QuotaMemberAllocationState;

const sub0 = (a: bigint, b: bigint) => (a > b ? a - b : 0n);
const bumpNum = (m: Map<string, number>, k: string, d: number) => {
  const v = (m.get(k) ?? 0) + d;
  if (v <= 0) m.delete(k);
  else m.set(k, v);
};

export function createMemoryQuotaGuard(options?: MemoryQuotaGuardOptions): B.QuotaGuard {
  const clock = options?.now ?? (() => Date.now());
  const defTtl = options?.defaultHoldTtlMs ?? B.DEFAULT_HOLD_TTL_MS;
  const defGw = options?.defaultGwId ?? "";
  const orgs = new Map<string, OrgEntry>();
  const holdsByOrg = new Map<string, Map<string, HoldEntry>>();
  const keySpend = new Map<string, KeyEntry>();
  const memberAllocs = new Map<string, MemberEntry>();
  const keyConc = new Map<string, number>();
  const gwAlive = new Map<string, number>();
  const revoked = new Map<string, number>();
  const rpm = new Map<string, number>();
  const tpm = new Map<string, bigint>();
  let configEpoch = 0;
  let reserveOps = 0;

  const pruneMaps = (nowMs: number) => {
    const minBucket = Math.floor(nowMs / 60_000) - 1;
    for (const k of rpm.keys()) {
      if (Number(k.slice(k.lastIndexOf(":") + 1)) < minBucket) rpm.delete(k);
    }
    for (const k of tpm.keys()) {
      if (Number(k.slice(k.lastIndexOf(":") + 1)) < minBucket) tpm.delete(k);
    }
    for (const [k, e] of keySpend) {
      if (e.expireAtMs > 0 && nowMs >= e.expireAtMs && e.reservedAtoms === 0n) keySpend.delete(k);
    }
    for (const [h, exp] of revoked) {
      if (exp > 0 && nowMs >= exp) revoked.delete(h);
    }
  };

  const ksKey = (k: string, w: string) => `${k}\0${w}`;
  const maKey = (o: string, u: string) => `${o}\0${u}`;
  const activeKey = (k: string, w: string, nowMs: number) => {
    const e = keySpend.get(ksKey(k, w));
    if (!e || (e.expireAtMs > 0 && nowMs >= e.expireAtMs)) {
      keySpend.delete(ksKey(k, w));
      return null;
    }
    return e;
  };
  const releaseEntry = (orgId: string, h: HoldEntry) => {
    const o = orgs.get(orgId);
    if (o) {
      o.reservedAtoms = sub0(o.reservedAtoms, h.holdAtoms);
      o.inflight = Math.max(0, o.inflight - 1);
      o.holdsCount = Math.max(0, o.holdsCount - 1);
    }
    if (h.apiKeyId) {
      if (h.trackKeyConc) bumpNum(keyConc, h.apiKeyId, -1);
      const ks = h.windowKey ? keySpend.get(ksKey(h.apiKeyId, h.windowKey)) : undefined;
      if (ks) ks.reservedAtoms = sub0(ks.reservedAtoms, h.holdAtoms);
    }
    if (h.memberUserId) {
      const ma = memberAllocs.get(maKey(orgId, h.memberUserId));
      if (ma) ma.reservedAtoms = sub0(ma.reservedAtoms, h.holdAtoms);
    }
  };
  const dropHold = (orgId: string, reqId: string) => {
    const m = holdsByOrg.get(orgId);
    const h = m?.get(reqId);
    if (!m || !h) return null;
    m.delete(reqId);
    releaseEntry(orgId, h);
    if (m.size === 0) holdsByOrg.delete(orgId);
    return h;
  };
  const pruneExpired = (orgId: string, nowMs: number, limit: number) => {
    const m = holdsByOrg.get(orgId);
    if (!m?.size) return 0;
    let n = 0;
    for (const [reqId, h] of m) {
      if (h.expiresAtMs > nowMs) continue;
      m.delete(reqId);
      releaseEntry(orgId, h);
      n += 1;
      if (limit > 0 && n >= limit) break;
    }
    if (m.size === 0) holdsByOrg.delete(orgId);
    return n;
  };
  const applyOrg = (s: B.HydratedOrgBalance) => {
    B.assertLuaSafeAtoms(s.exactAvailAtoms, "exactAvailAtoms");
    const [asOf, cur] = [Math.trunc(s.hydratedAsOfMs), orgs.get(s.organizationId)];
    if (
      cur &&
      s.balanceVersion <= cur.balanceVersion &&
      (s.balanceVersion < cur.balanceVersion || asOf <= cur.hydratedAsOfMs)
    )
      return false;
    orgs.set(s.organizationId, {
      organizationId: s.organizationId,
      availAtoms: s.exactAvailAtoms,
      balanceVersion: s.balanceVersion,
      hydratedAsOfMs: asOf,
      frozenDebt: s.frozenDebt,
      nextExpiryMs: Math.trunc(s.nextExpiryMs),
      reservedAtoms: cur?.reservedAtoms ?? 0n,
      inflight: cur?.inflight ?? 0,
      holdsCount: cur?.holdsCount ?? 0,
    });
    return true;
  };
  const applyKey = (s: B.HydratedKeySpend, win: ApiKeySpendWindow | undefined, nowMs: number) => {
    B.assertKeySpend(s);
    const expMs = B.resolveWindowExpireSec(s.windowKey, win) * 1000;
    const cur = activeKey(s.apiKeyId, s.windowKey, nowMs);
    if (cur && s.spendVersion <= cur.spendVersion) return false;
    keySpend.set(ksKey(s.apiKeyId, s.windowKey), {
      apiKeyId: s.apiKeyId,
      windowKey: s.windowKey,
      spentAtoms: s.spentAtoms,
      reservedAtoms: cur?.reservedAtoms ?? 0n,
      spendVersion: s.spendVersion,
      expireAtMs: expMs > 0 ? expMs : (cur?.expireAtMs ?? 0),
    });
    return true;
  };
  const applyMember = (s: B.HydratedMemberAllocation) => {
    B.assertMemberAllocation(s);
    const key = maKey(s.organizationId, s.userId);
    const cur = memberAllocs.get(key);
    if (
      cur &&
      (s.allocationVersion < cur.allocationVersion ||
        (s.allocationVersion === cur.allocationVersion && !(s.revoked && !cur.revoked)))
    )
      return false;
    memberAllocs.set(key, {
      organizationId: s.organizationId,
      userId: s.userId,
      allocatedAtoms: s.allocatedAtoms,
      spentAtoms: s.spentAtoms,
      reservedAtoms: cur?.reservedAtoms ?? 0n,
      allocationVersion: s.allocationVersion,
      expiresAtMs: Math.trunc(s.expiresAtMs),
      revoked: s.revoked,
    });
    return true;
  };
  const isRevokedAt = (h: string, nowMs: number) => {
    const exp = revoked.get(h);
    if (exp === undefined) return false;
    return exp > 0 && nowMs >= exp ? !revoked.delete(h) : true;
  };

  const syncBalance = async (s: B.HydratedOrgBalance) => applyOrg(s);
  return {
    async reserve(req: B.ReserveRequest): Promise<B.ReserveResult> {
      const nowMs = Math.trunc(req.nowMs ?? clock());
      if ((++reserveOps & 255) === 0) pruneMaps(nowMs);
      const n = B.normalizeReserveRequest(req, defTtl, defGw, nowMs);
      const rej = (reason: B.ReserveRejectReason): B.ReserveResult => ({
        status: "REJECT",
        reason,
        nowMs,
        configEpoch,
      });
      if (req.keyHash && isRevokedAt(req.keyHash, nowMs)) return rej("KEY_REVOKED");
      pruneExpired(n.orgId, nowMs, 64);
      const o = orgs.get(n.orgId);
      if (!o) return { status: "CACHE_MISS", nowMs, configEpoch };
      if (o.frozenDebt) return rej("FROZEN_DEBT");
      if (o.nextExpiryMs > 0 && nowMs >= o.nextExpiryMs)
        return { status: "STALE_EXPIRY", nowMs, configEpoch };
      const orgHolds = holdsByOrg.get(n.orgId);
      if (orgHolds?.has(n.requestId)) return rej("DUPLICATE_REQUEST");
      if (n.orgMaxConc > 0 && o.inflight + 1 > n.orgMaxConc) return rej("ORG_CONCURRENCY_LIMIT");
      if (n.apiKeyId && n.keyMaxConc > 0 && (keyConc.get(n.apiKeyId) ?? 0) + 1 > n.keyMaxConc)
        return rej("KEY_CONCURRENCY_LIMIT");

      const b = Math.floor(nowMs / 60_000);
      const pw = 1 - (nowMs % 60_000) / 60_000;
      const [ck, pk] = [`${n.apiKeyId}:${b}`, `${n.apiKeyId}:${b - 1}`];
      const rpmUsed = (rpm.get(pk) ?? 0) * pw + (rpm.get(ck) ?? 0) + 1;
      if (n.apiKeyId && n.rpmLimit > 0 && rpmUsed > n.rpmLimit) return rej("RATE_LIMIT_RPM");
      const tpmUsed =
        Number(tpm.get(pk) ?? 0n) * pw + Number(tpm.get(ck) ?? 0n) + Number(n.estTokens);
      if (n.apiKeyId && n.tpmLimit > 0n && n.estTokens > 0n && tpmUsed > Number(n.tpmLimit))
        return rej("RATE_LIMIT_TPM");
      if (o.availAtoms - o.reservedAtoms < (n.maxEst > n.minBal ? n.maxEst : n.minBal))
        return rej("INSUFFICIENT_BALANCE");

      let ke: KeyEntry | null = null;
      if (n.spendLimit !== null && n.apiKeyId) {
        ke = activeKey(n.apiKeyId, n.windowKey, nowMs);
        if (!ke) return { status: "KEY_CACHE_MISS", windowKey: n.windowKey, nowMs, configEpoch };
        if (ke.spentAtoms + ke.reservedAtoms + n.maxEst > n.spendLimit)
          return rej("KEY_SPEND_LIMIT_EXCEEDED");
      }
      let ma: MemberEntry | null = null;
      if (n.memberUserId) {
        ma = memberAllocs.get(maKey(n.orgId, n.memberUserId)) ?? null;
        if (!ma)
          return { status: "MEMBER_CACHE_MISS", memberUserId: n.memberUserId, nowMs, configEpoch };
        if (
          ma.revoked ||
          (ma.expiresAtMs > 0 && nowMs >= ma.expiresAtMs) ||
          ma.allocatedAtoms - ma.spentAtoms - ma.reservedAtoms < n.maxEst
        )
          return rej("MEMBER_ALLOCATION_EXCEEDED");
      }
      const holds = orgHolds ?? new Map<string, HoldEntry>();
      if (!orgHolds) holdsByOrg.set(n.orgId, holds);
      const boundWin = n.spendLimit !== null ? n.windowKey : "";
      const trackKeyConc = Boolean(n.apiKeyId && n.keyMaxConc > 0);
      holds.set(n.requestId, {
        holdAtoms: n.maxEst,
        apiKeyId: n.apiKeyId,
        windowKey: boundWin,
        memberUserId: n.memberUserId,
        gwId: n.gwId,
        createdAtMs: nowMs,
        expiresAtMs: nowMs + n.ttlMs,
        trackKeyConc,
      });
      o.reservedAtoms += n.maxEst;
      o.inflight += 1;
      o.holdsCount += 1;
      if (trackKeyConc) bumpNum(keyConc, n.apiKeyId, 1);
      if (ke) {
        ke.reservedAtoms += n.maxEst;
        if (n.winExpSec > 0) ke.expireAtMs = n.winExpSec * 1000;
      }
      if (ma) ma.reservedAtoms += n.maxEst;
      if (n.apiKeyId && n.rpmLimit > 0) bumpNum(rpm, ck, 1);
      if (n.apiKeyId && n.tpmLimit > 0n && n.estTokens > 0n)
        tpm.set(ck, (tpm.get(ck) ?? 0n) + n.estTokens);
      return {
        status: "OK",
        nowMs,
        configEpoch,
        lease: n.toLease(boundWin || null, nowMs, configEpoch, o.balanceVersion),
      };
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
      const o = orgs.get(orgId);
      if (!o) return { status: "REJECT", reason: "ORG_UNHYDRATED" };
      const h = holdsByOrg.get(orgId)?.get(requestId);
      if (!h) return { status: "REJECT", reason: "HOLD_NOT_FOUND" };
      if (deltaAtoms === 0n) return { status: "OK", newHoldAtoms: h.holdAtoms };
      const nowMs = Math.trunc(topUpOpts?.nowMs ?? clock());
      if (o.frozenDebt) return { status: "REJECT", reason: "FROZEN_DEBT" };
      if (o.nextExpiryMs > 0 && nowMs >= o.nextExpiryMs)
        return { status: "REJECT", reason: "STALE_EXPIRY" };
      if (o.availAtoms - o.reservedAtoms - minBal < deltaAtoms)
        return { status: "REJECT", reason: "INSUFFICIENT_BALANCE" };
      let ke: KeyEntry | null = null;
      if (h.apiKeyId && h.windowKey) {
        ke = activeKey(h.apiKeyId, h.windowKey, nowMs);
        if (!ke) return { status: "REJECT", reason: "KEY_UNHYDRATED" };
        if (spendLimit !== null && ke.spentAtoms + ke.reservedAtoms + deltaAtoms > spendLimit)
          return { status: "REJECT", reason: "KEY_SPEND_LIMIT_EXCEEDED" };
      } else if (spendLimit !== null && h.apiKeyId) {
        return { status: "REJECT", reason: "KEY_UNHYDRATED" };
      }
      let ma: MemberEntry | null = null;
      if (h.memberUserId) {
        ma = memberAllocs.get(maKey(orgId, h.memberUserId)) ?? null;
        if (!ma) return { status: "REJECT", reason: "MEMBER_UNHYDRATED" };
        if (
          ma.revoked ||
          (ma.expiresAtMs > 0 && nowMs >= ma.expiresAtMs) ||
          ma.allocatedAtoms - ma.spentAtoms - ma.reservedAtoms < deltaAtoms
        )
          return { status: "REJECT", reason: "MEMBER_ALLOCATION_EXCEEDED" };
      }
      h.holdAtoms += deltaAtoms;
      o.reservedAtoms += deltaAtoms;
      if (ke) ke.reservedAtoms += deltaAtoms;
      if (ma) ma.reservedAtoms += deltaAtoms;
      return { status: "OK", newHoldAtoms: h.holdAtoms };
    },
    renewHold: async (orgId, reqId, ttlMs = defTtl) => {
      const h = holdsByOrg.get(orgId)?.get(reqId);
      if (!h) return false;
      h.expiresAtMs = Math.trunc(clock()) + Math.trunc(ttlMs);
      return true;
    },
    renewHoldBatch: async (items) => {
      if (!items.length) return [];
      const nowMs = Math.trunc(clock());
      return items.map((item) => {
        const h = holdsByOrg.get(item.orgId)?.get(item.requestId);
        if (!h) return false;
        h.expiresAtMs = nowMs + Math.trunc(item.ttlMs ?? defTtl);
        return true;
      });
    },
    releaseHold: async (orgId, reqId) => dropHold(orgId, reqId) !== null,
    async syncSettle(req: B.SyncSettleRequest) {
      const h = req.requestId ? dropHold(req.organizationId, req.requestId) : null;
      const orgUpdated = applyOrg(req.orgBalance);
      const apiKeyId = req.keySpend?.apiKeyId || h?.apiKeyId || "";
      const windowKey = req.keySpend?.windowKey || h?.windowKey || "";
      const keyUpdated =
        req.keySpend && apiKeyId && windowKey
          ? applyKey(
              { ...req.keySpend, apiKeyId, windowKey },
              req.keySpendWindow ?? undefined,
              Math.trunc(clock()),
            )
          : false;
      const result: B.SyncSettleResult = { released: h !== null, orgUpdated, keyUpdated };
      if (req.memberAllocation) {
        result.memberUpdated = applyMember(req.memberAllocation);
      }
      return result;
    },
    async syncSettleBatch(reqs) {
      if (!reqs.length) return [];
      const settled = await Promise.allSettled(
        reqs.map((r) => Promise.resolve().then(() => this.syncSettle(r))),
      );
      const failed = settled.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (failed) throw failed.reason;
      return settled.map((r) => (r as PromiseFulfilledResult<B.SyncSettleResult>).value);
    },
    syncBalance,
    hydrateOrg: syncBalance,
    hydrateKey: async (s, w) => applyKey(s, w, Math.trunc(clock())),
    hydrateMemberAllocation: async (s) => applyMember(s),
    syncMemberAllocation: async (s) => applyMember(s),
    heartbeat: async (gwId, ttlSec = B.DEFAULT_GATEWAY_HEARTBEAT_TTL_SEC) => {
      B.assertNoPipe(gwId, "gwId");
      gwAlive.set(gwId, Math.trunc(clock()) + Math.max(1, Math.trunc(ttlSec)) * 1000);
    },
    async sweepOrphanHolds(sweepOpts) {
      const nowMs = Math.trunc(clock());
      const graceMs = Math.max(
        0,
        Math.trunc(sweepOpts?.deadGraceMs ?? B.DEFAULT_GATEWAY_HEARTBEAT_TTL_SEC * 1000),
      );
      pruneMaps(nowMs);
      const ids = [...holdsByOrg.keys()];
      let holdsSwept = 0;
      for (const id of ids) {
        holdsSwept += pruneExpired(id, nowMs, 0);
        const m = holdsByOrg.get(id);
        if (!m) continue;
        for (const [reqId, h] of m)
          if (h.gwId && nowMs - h.createdAtMs >= graceMs && (gwAlive.get(h.gwId) ?? 0) <= nowMs) {
            m.delete(reqId);
            releaseEntry(id, h);
            holdsSwept += 1;
          }
        if (m.size === 0) holdsByOrg.delete(id);
      }
      return { orgsScanned: ids.length, holdsSwept };
    },
    publishConfigEpoch: async () => ++configEpoch,
    getConfigEpoch: async () => configEpoch,
    revokeKeyTombstone: async (h, ttlSec) => {
      revoked.set(h, ttlSec !== undefined && ttlSec > 0 ? Math.trunc(clock()) + ttlSec * 1000 : 0);
    },
    clearKeyTombstone: async (h) => {
      revoked.delete(h);
    },
    isKeyRevoked: async (h) => isRevokedAt(h, Math.trunc(clock())),
    inspectOrgState: async (orgId) => {
      const o = orgs.get(orgId);
      return o ? { ...o } : null;
    },
    inspectKeySpend: async (k, w) => {
      const e = activeKey(k, w, Math.trunc(clock()));
      if (!e) return null;
      const { expireAtMs: _, ...rest } = e;
      return rest;
    },
    inspectMemberAllocation: async (orgId, userId) => {
      const m = memberAllocs.get(maKey(orgId, userId));
      return m ? { ...m } : null;
    },
    listActiveHoldOrgs: async () => [...holdsByOrg.keys()].sort(),
    ping: async () => true,
    close: async () => undefined,
  };
}
