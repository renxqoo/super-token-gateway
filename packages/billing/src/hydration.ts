import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import * as B from "./types.ts";

type OrgR = B.StrRow<
  | "organization_id"
  | "cash_atoms"
  | "balance_version"
  | "hydrated_as_of_ms"
  | "grant_atoms"
  | "sub_atoms"
  | "next_expiry_ms"
> & { currency: SettlementCurrency; frozen_debt: boolean };
type KeyR = {
  api_key_id: string;
  currency: SettlementCurrency;
  spent_atoms: string | null;
  spend_version: string | null;
};
type BuckR = B.StrRow<"api_key_id" | "window_key" | "spent_atoms" | "spend_version"> & {
  currency: SettlementCurrency;
};
type MemberAllocR = B.StrRow<
  | "organization_id"
  | "user_id"
  | "allocated_atoms"
  | "spent_atoms"
  | "allocation_version"
  | "expires_at_ms"
> & {
  currency: SettlementCurrency;
  revoked_at?: string | null | undefined;
};

function mapOrgRow(r: OrgR): B.HydratedOrgBalance {
  const [cashAtoms, grantAtoms, subscriptionAtoms] = [
    B.toBigInt(r.cash_atoms, "c"),
    B.toBigInt(r.grant_atoms, "g"),
    B.toBigInt(r.sub_atoms, "s"),
  ];
  const frozenDebt = r.frozen_debt === true || cashAtoms < 0n;
  const exactAvailAtoms = frozenDebt ? 0n : cashAtoms + grantAtoms + subscriptionAtoms;
  B.assertLuaSafeAtoms(exactAvailAtoms, "exactAvailAtoms");
  return {
    organizationId: r.organization_id,
    currency: r.currency,
    cashAtoms,
    grantAtoms,
    subscriptionAtoms,
    exactAvailAtoms,
    balanceVersion: B.toBigInt(r.balance_version, "v"),
    hydratedAsOfMs: B.toNum(r.hydrated_as_of_ms, "t"),
    frozenDebt,
    nextExpiryMs: B.toNum(r.next_expiry_ms, "e"),
  };
}

export async function readOrgBalancesInTx(
  tx: SQL,
  orgIds?: readonly string[],
  asOfMs = Date.now(),
): Promise<B.HydratedOrgBalance[]> {
  if (orgIds && orgIds.length === 0) return [];
  const safeMs = Math.max(0, Math.trunc(asOfMs)).toString();
  const filter = orgIds ? tx.array([...new Set(orgIds)].sort(B.cmpAsc), "UUID") : null;
  const rows = await tx<OrgR[]>`
    WITH eff AS (SELECT CEIL(EXTRACT(EPOCH FROM GREATEST(now(), to_timestamp(${safeMs}::numeric / 1000))) * 1000)::bigint AS ts_ms),
    eff_ts AS (SELECT ts_ms, to_timestamp(ts_ms::numeric / 1000) AS ts FROM eff)
    SELECT w.organization_id, w.currency, w.cash_atoms::text, w.balance_version::text, w.frozen_debt, eff_ts.ts_ms::text AS hydrated_as_of_ms,
      coalesce(g.ga, 0)::text AS grant_atoms, coalesce(s.sa, 0)::text AS sub_atoms, coalesce(LEAST(g.ng, s.ns), 0)::text AS next_expiry_ms
    FROM public.wallets w CROSS JOIN eff_ts
    LEFT JOIN LATERAL (SELECT coalesce(sum(wg.remaining_atoms), 0)::bigint AS ga, min(CASE WHEN wg.expires_at IS NOT NULL THEN CEIL(EXTRACT(EPOCH FROM wg.expires_at) * 1000)::bigint END) AS ng FROM public.wallet_grants wg WHERE wg.organization_id = w.organization_id AND wg.remaining_atoms > 0 AND (wg.expires_at IS NULL OR wg.expires_at > eff_ts.ts)) g ON true
    LEFT JOIN LATERAL (SELECT coalesce(sum(sub.remaining_atoms), 0)::bigint AS sa, min(CEIL(EXTRACT(EPOCH FROM sub.period_end) * 1000)::bigint) AS ns FROM public.subscriptions sub WHERE sub.organization_id = w.organization_id AND sub.status = 'ACTIVE' AND sub.remaining_atoms > 0 AND sub.period_end > eff_ts.ts) s ON true
    WHERE (${filter}::uuid[] IS NULL OR w.organization_id = ANY(${filter}::uuid[]))
    ORDER BY w.organization_id ASC
  `;
  return rows.map(mapOrgRow);
}

export async function readOrgBalanceInTx(
  tx: SQL,
  orgId: string,
  asOfMs = Date.now(),
): Promise<B.HydratedOrgBalance> {
  const [snap] = await readOrgBalancesInTx(tx, [orgId], asOfMs);
  if (!snap) throw new B.BillingError("WALLET_NOT_FOUND", `Wallet not found: ${orgId}`, 404);
  return snap;
}

export const hydrateOrgBalance = (db: SQL, orgId: string, asOfMs = Date.now()) =>
  db.begin("isolation level repeatable read read only", (tx) =>
    readOrgBalanceInTx(tx, orgId, asOfMs),
  );

export async function hydrateKeySpend(
  db: SQL,
  apiKeyId: string,
  windowKey: string,
): Promise<B.HydratedKeySpend> {
  const [r]: KeyR[] =
    await db`SELECT k.id AS api_key_id, o.settlement_currency AS currency, b.spent_atoms::text, b.spend_version::text FROM public.api_keys k JOIN public.organizations o ON o.id = k.organization_id LEFT JOIN public.api_key_spend_buckets b ON b.api_key_id = k.id AND b.window_key = ${windowKey} WHERE k.id = ${apiKeyId}::uuid`;
  if (!r) throw new B.BillingError("API_KEY_NOT_FOUND", `API key not found: ${apiKeyId}`, 404);
  const spentAtoms = r.spent_atoms !== null ? B.toBigInt(r.spent_atoms, "sp") : 0n;
  B.assertLuaSafeAtoms(spentAtoms, "spentAtoms");
  return {
    apiKeyId: r.api_key_id,
    windowKey,
    currency: r.currency,
    spentAtoms,
    spendVersion: r.spend_version !== null ? B.toBigInt(r.spend_version, "sv") : 0n,
  };
}

export async function readMemberAllocationInTx(
  tx: SQL,
  orgId: string,
  userId: string,
): Promise<B.HydratedMemberAllocation> {
  const [active]: MemberAllocR[] = await tx`
    SELECT
      organization_id,
      user_id,
      currency,
      allocated_atoms::text,
      spent_atoms::text,
      allocation_version::text,
      CASE
        WHEN expires_at IS NULL THEN '0'
        ELSE CEIL(EXTRACT(EPOCH FROM expires_at) * 1000)::bigint::text
      END AS expires_at_ms
    FROM public.enterprise_member_allocations
    WHERE organization_id = ${orgId}::uuid
      AND user_id = ${userId}::uuid
      AND revoked_at IS NULL
    LIMIT 1
  `;
  if (active) {
    const snap: B.HydratedMemberAllocation = {
      organizationId: active.organization_id,
      userId: active.user_id,
      currency: active.currency,
      allocatedAtoms: B.toBigInt(active.allocated_atoms, "al"),
      spentAtoms: B.toBigInt(active.spent_atoms, "sp"),
      allocationVersion: B.toBigInt(active.allocation_version, "av"),
      expiresAtMs: B.toNum(active.expires_at_ms, "exp"),
      revoked: false,
    };
    B.assertMemberAllocation(snap);
    return snap;
  }
  const [fallback]: { currency: SettlementCurrency; max_ver: string }[] = await tx`
    SELECT
      o.settlement_currency AS currency,
      coalesce(
        (
          SELECT max(a.allocation_version)
          FROM public.enterprise_member_allocations a
          WHERE a.organization_id = o.id AND a.user_id = ${userId}::uuid
        ),
        0
      )::text AS max_ver
    FROM public.organizations o
    WHERE o.id = ${orgId}::uuid
  `;
  return {
    organizationId: orgId,
    userId,
    currency: fallback?.currency ?? "USD",
    allocatedAtoms: 0n,
    spentAtoms: 0n,
    allocationVersion: fallback ? B.toBigInt(fallback.max_ver, "av") : 0n,
    expiresAtMs: 0,
    revoked: true,
  };
}

export const hydrateMemberAllocation = (db: SQL, orgId: string, userId: string) =>
  db.begin("isolation level repeatable read read only", (tx) =>
    readMemberAllocationInTx(tx, orgId, userId),
  );

type HydrationSingleflight = {
  readonly org: Map<string, Promise<boolean>>;
  readonly key: Map<string, Promise<boolean>>;
  readonly member: Map<string, Promise<boolean>>;
};

const hydrationSingleflights = new WeakMap<B.QuotaGuard, HydrationSingleflight>();

function getHydrationSingleflight(qg: B.QuotaGuard): HydrationSingleflight {
  let state = hydrationSingleflights.get(qg);
  if (!state) {
    state = { org: new Map(), key: new Map(), member: new Map() };
    hydrationSingleflights.set(qg, state);
  }
  return state;
}

function runSingleflight<T>(
  map: Map<string, Promise<T>>,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const existing = map.get(key);
  if (existing) return existing;
  const p = fn().finally(() => {
    if (map.get(key) === p) map.delete(key);
  });
  map.set(key, p);
  return p;
}

export async function admitWithHydration(
  db: SQL,
  qg: B.QuotaGuard,
  req: B.ReserveRequest,
): Promise<B.ReserveResult> {
  const sf = getHydrationSingleflight(qg);
  for (let attempt = 0; attempt <= 4; attempt++) {
    const res = await qg.reserve(req);
    if (res.status === "OK" || res.status === "REJECT" || attempt === 4) return res;
    if (res.status === "KEY_CACHE_MISS") {
      if (!req.apiKeyId) throw new B.BillingError("INVALID_ARGUMENT", "apiKeyId required");
      const apiKeyId = req.apiKeyId;
      const win = req.spendLimitWindow ?? undefined;
      await runSingleflight(sf.key, `${apiKeyId}:${res.windowKey}`, () =>
        hydrateKeySpend(db, apiKeyId, res.windowKey).then((s) => qg.hydrateKey(s, win)),
      );
      continue;
    }
    if (res.status === "MEMBER_CACHE_MISS") {
      await runSingleflight(sf.member, `${req.organizationId}:${res.memberUserId}`, () =>
        hydrateMemberAllocation(db, req.organizationId, res.memberUserId).then((s) =>
          qg.hydrateMemberAllocation(s),
        ),
      );
      continue;
    }
    const tasks: Promise<unknown>[] = [
      runSingleflight(sf.org, req.organizationId, () =>
        hydrateOrgBalance(db, req.organizationId, res.nowMs).then((s) => qg.hydrateOrg(s)),
      ),
    ];
    if (
      res.status === "CACHE_MISS" &&
      req.apiKeyId &&
      req.spendLimitAtoms !== null &&
      req.spendLimitAtoms !== undefined
    ) {
      const apiKeyId = req.apiKeyId;
      const win = req.spendLimitWindow ?? "LIFETIME";
      const wk = req.windowKey ?? B.computeSpendWindowKey(win, res.nowMs);
      tasks.push(
        runSingleflight(sf.key, `${apiKeyId}:${wk}`, () =>
          hydrateKeySpend(db, apiKeyId, wk).then((s) => qg.hydrateKey(s, win)),
        ),
      );
    }
    if (res.status === "CACHE_MISS" && req.memberUserId) {
      const memberUserId = req.memberUserId;
      tasks.push(
        runSingleflight(sf.member, `${req.organizationId}:${memberUserId}`, () =>
          hydrateMemberAllocation(db, req.organizationId, memberUserId).then((s) =>
            qg.hydrateMemberAllocation(s),
          ),
        ),
      );
    }
    await Promise.all(tasks);
  }
  throw new B.BillingError("QUOTA_HYDRATION_FAILED", "Exceeded hydration retries", 503);
}

async function runChunked<T>(items: readonly T[], fn: (item: T) => Promise<unknown>) {
  let ok = 0;
  for (let i = 0; i < items.length; i += 16) {
    const res = await Promise.allSettled(
      items.slice(i, i + 16).map((x) => Promise.resolve().then(() => fn(x))),
    );
    for (const r of res)
      if (r.status === "fulfilled") ok += 1;
      else
        console.error(
          JSON.stringify({
            service: "billing",
            event: "reconcile_failed",
            error: r.reason instanceof Error ? r.reason.message : String(r.reason),
          }),
        );
  }
  return ok;
}

export async function reconcileQuotaCache(db: SQL, qg: B.QuotaGuard) {
  const { orgs, keys, members } = await db.begin(
    "isolation level repeatable read read only",
    async (tx) => {
      const orgs = await readOrgBalancesInTx(tx);
      const bRows: BuckR[] =
        await tx`SELECT api_key_id, window_key, currency, spent_atoms::text, spend_version::text FROM public.api_key_spend_buckets WHERE window_key = 'LIFETIME' OR (window_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND window_key >= to_char((now() AT TIME ZONE 'UTC')::date - 2, 'YYYY-MM-DD')) OR (window_key ~ '^[0-9]{4}-[0-9]{2}$' AND window_key >= to_char(now() AT TIME ZONE 'UTC' - INTERVAL '48 hours', 'YYYY-MM')) ORDER BY api_key_id ASC, window_key ASC`;
      const mRows: MemberAllocR[] = await tx`
        SELECT DISTINCT ON (organization_id, user_id)
          organization_id,
          user_id,
          currency,
          allocated_atoms::text,
          spent_atoms::text,
          allocation_version::text,
          CASE
            WHEN expires_at IS NULL THEN '0'
            ELSE CEIL(EXTRACT(EPOCH FROM expires_at) * 1000)::bigint::text
          END AS expires_at_ms,
          revoked_at::text
        FROM public.enterprise_member_allocations
        ORDER BY organization_id ASC, user_id ASC, (revoked_at IS NULL) DESC, allocation_version DESC, created_at DESC
      `;
      return {
        orgs,
        keys: bRows.map((b) => ({
          apiKeyId: b.api_key_id,
          windowKey: b.window_key,
          currency: b.currency,
          spentAtoms: B.toBigInt(b.spent_atoms, "s"),
          spendVersion: B.toBigInt(b.spend_version, "v"),
        })),
        members: mRows.map((m) => ({
          organizationId: m.organization_id,
          userId: m.user_id,
          currency: m.currency,
          allocatedAtoms: B.toBigInt(m.allocated_atoms, "al"),
          spentAtoms: B.toBigInt(m.spent_atoms, "sp"),
          allocationVersion: B.toBigInt(m.allocation_version, "av"),
          expiresAtMs: B.toNum(m.expires_at_ms, "exp"),
          revoked: m.revoked_at !== null && m.revoked_at !== undefined,
        })),
      };
    },
  );
  return {
    orgsSynced: await runChunked(orgs, (s) => qg.syncBalance(s)),
    keyBucketsSynced: await runChunked(keys, (b) => qg.hydrateKey(b)),
    memberAllocationsSynced: await runChunked(members, (m) => qg.syncMemberAllocation(m)),
  };
}
