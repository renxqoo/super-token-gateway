import type { SQL } from "bun";

const LEASE_ADVISORY_NS = {
  api_key: 88421006,
  wallet: 88421004,
  supplier: 88421005,
} as const;

export type LeaseAdvisoryKind = keyof typeof LEASE_ADVISORY_NS;

export async function lockLeaseAdvisoryTx(
  tx: SQL,
  kind: LeaseAdvisoryKind,
  ids: readonly string[],
  nowait = false,
): Promise<void> {
  const uniqueIds = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (uniqueIds.length === 0) return;
  const ns = LEASE_ADVISORY_NS[kind];
  if (!nowait) {
    await tx`
      SELECT pg_advisory_xact_lock(${ns}::int, slot)
      FROM (
        SELECT DISTINCT hashtext(id::text) AS slot
        FROM unnest(${uniqueIds}::uuid[]) AS u(id)
        ORDER BY slot
      ) s
    `;
    return;
  }
  const [row] = await tx<{ ok: boolean }[]>`
    SELECT coalesce(bool_and(pg_try_advisory_xact_lock(${ns}::int, slot)), true) AS ok
    FROM (
      SELECT DISTINCT hashtext(id::text) AS slot
      FROM unnest(${uniqueIds}::uuid[]) AS u(id)
      ORDER BY slot
    ) s
  `;
  if (!row?.ok) {
    const error = new Error("Lease advisory lock unavailable") as Error & { errno?: string };
    error.errno = "55P03";
    throw error;
  }
}

export async function lockActiveApiKeyLeasesAdvisoryTx(
  tx: SQL,
  apiKeyId: string,
): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`
    WITH targets AS MATERIALIZED (
      SELECT id, hashtext(id::text) AS slot
      FROM public.api_key_leases
      WHERE api_key_id = ${apiKeyId}::uuid AND state = 'ACTIVE'
    ), locked AS MATERIALIZED (
      SELECT pg_advisory_xact_lock(88421006, slot)
      FROM (SELECT DISTINCT slot FROM targets ORDER BY slot) s
    )
    SELECT id::text AS id
    FROM targets
    WHERE (SELECT count(*) FROM locked) >= 0
    ORDER BY id
  `;
  return rows.map((r) => r.id);
}

export async function lockActiveWalletLeasesAdvisoryTx(
  tx: SQL,
  walletId: string,
): Promise<string[]> {
  const rows = await tx<{ id: string }[]>`
    WITH targets AS MATERIALIZED (
      SELECT id, hashtext(id::text) AS slot
      FROM public.wallet_leases
      WHERE wallet_id = ${walletId}::uuid AND state = 'ACTIVE'
    ), locked AS MATERIALIZED (
      SELECT pg_advisory_xact_lock(88421004, slot)
      FROM (SELECT DISTINCT slot FROM targets ORDER BY slot) s
    )
    SELECT id::text AS id
    FROM targets
    WHERE (SELECT count(*) FROM locked) >= 0
    ORDER BY id
  `;
  return rows.map((r) => r.id);
}
