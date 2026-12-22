import { fastUuidV7 } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import * as B from "./types.ts";
import { lockWalletsAsc } from "./wallet-mutations.ts";

const TS_ISO_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

export type MemberAllocationRecord = {
  readonly id: string;
  readonly organization_id: string;
  readonly user_id: string;
  readonly currency: SettlementCurrency;
  readonly allocated_atoms: string;
  readonly spent_atoms: string;
  readonly remaining_atoms: string;
  readonly expires_at: string | null;
  readonly revoked_at: string | null;
  readonly revoked_by_user_id: string | null;
  readonly reason: string | null;
  readonly allocation_version: string;
  readonly created_at: string;
};

export type UpsertMemberAllocationInput = {
  readonly organizationId: string;
  readonly userId: string;
  readonly actorUserId?: string | null | undefined;
  readonly allocatedAtoms: bigint;
  readonly expiresAt?: string | null | undefined;
  readonly reason?: string | null | undefined;
};

export type UpdateMemberAllocationInput = {
  readonly organizationId: string;
  readonly allocationId: string;
  readonly actorUserId?: string | null | undefined;
  readonly allocatedAtoms?: bigint | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly reason?: string | null | undefined;
};

export type BatchMemberAllocationItemInput = {
  readonly userId: string;
  readonly allocatedAtoms: bigint;
  readonly expiresAt?: string | null | undefined;
  readonly reason?: string | null | undefined;
};

export type BatchUpsertMemberAllocationsInput = {
  readonly organizationId: string;
  readonly actorUserId?: string | null | undefined;
  readonly items: readonly BatchMemberAllocationItemInput[];
};

export type RevokeMemberAllocationInput = {
  readonly organizationId: string;
  readonly allocationId: string;
  readonly actorUserId?: string | null | undefined;
  readonly reason?: string | null | undefined;
};

type RawAllocRow = {
  id: string;
  organization_id: string;
  user_id: string;
  currency: SettlementCurrency;
  allocated_atoms: string;
  spent_atoms: string;
  expires_at: string | null;
  expires_at_ms: string;
  revoked_at: string | null;
  revoked_by_user_id: string | null;
  reason: string | null;
  allocation_version: string;
  created_at: string;
};

function mapAllocRow(row: RawAllocRow): {
  allocation: MemberAllocationRecord;
  snapshot: B.HydratedMemberAllocation;
} {
  const allocated = B.toBigInt(row.allocated_atoms, "allocated_atoms");
  const spent = B.toBigInt(row.spent_atoms, "spent_atoms");
  const remaining = allocated > spent ? allocated - spent : 0n;
  const allocation: MemberAllocationRecord = {
    id: row.id,
    organization_id: row.organization_id,
    user_id: row.user_id,
    currency: row.currency,
    allocated_atoms: allocated.toString(),
    spent_atoms: spent.toString(),
    remaining_atoms: remaining.toString(),
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
    revoked_by_user_id: row.revoked_by_user_id,
    reason: row.reason,
    allocation_version: row.allocation_version,
    created_at: row.created_at,
  };
  const snapshot: B.HydratedMemberAllocation = {
    organizationId: row.organization_id,
    userId: row.user_id,
    currency: row.currency,
    allocatedAtoms: allocated,
    spentAtoms: spent,
    allocationVersion: B.toBigInt(row.allocation_version, "allocation_version"),
    expiresAtMs: B.toNum(row.expires_at_ms, "expires_at_ms"),
    revoked: row.revoked_at !== null,
  };
  return { allocation, snapshot };
}

function assertPositiveAllocationAtoms(atoms: bigint): void {
  if (atoms <= 0n) {
    throw new B.BillingError("INVALID_ARGUMENT", "allocatedAtoms must be positive", 400);
  }
  B.assertLuaSafeAtoms(atoms, "allocatedAtoms");
}

function normalizeExpiresAt(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new B.BillingError("INVALID_ARGUMENT", "Invalid expiresAt timestamp", 400);
  }
  return new Date(ms).toISOString();
}

const ALLOC_RETURNING = `
  id,
  organization_id,
  user_id,
  currency,
  allocated_atoms::text,
  spent_atoms::text,
  to_char(expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
  CASE
    WHEN expires_at IS NULL THEN '0'
    ELSE CEIL(EXTRACT(EPOCH FROM expires_at) * 1000)::bigint::text
  END AS expires_at_ms,
  to_char(revoked_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS revoked_at,
  revoked_by_user_id,
  reason,
  allocation_version::text,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

async function upsertOneInTx(
  tx: SQL,
  organizationId: string,
  currency: SettlementCurrency,
  item: {
    readonly userId: string;
    readonly allocatedAtoms: bigint;
    readonly expiresAt?: string | null | undefined;
    readonly reason?: string | null | undefined;
  },
): Promise<{ allocation: MemberAllocationRecord; snapshot: B.HydratedMemberAllocation }> {
  const expiresIso = normalizeExpiresAt(item.expiresAt);
  const [member] = await tx<{ user_id: string }[]>`
    SELECT user_id
    FROM public.org_members
    WHERE organization_id = ${organizationId}::uuid AND user_id = ${item.userId}::uuid
  `;
  if (!member) {
    throw new B.BillingError("MEMBER_NOT_FOUND", "User is not a member of this organization", 404);
  }

  const [existing] = await tx<{ id: string; spent_atoms: string; allocation_version: string }[]>`
    SELECT id, spent_atoms::text, allocation_version::text
    FROM public.enterprise_member_allocations
    WHERE organization_id = ${organizationId}::uuid
      AND user_id = ${item.userId}::uuid
      AND revoked_at IS NULL
    FOR UPDATE
  `;

  if (existing) {
    const spent = B.toBigInt(existing.spent_atoms, "spent_atoms");
    if (item.allocatedAtoms < spent) {
      throw new B.BillingError(
        "ALLOCATION_BELOW_SPENT",
        "allocated_atoms cannot be less than current spent_atoms",
        409,
      );
    }
    const nextVer = B.toBigInt(existing.allocation_version, "allocation_version") + 1n;
    const setExpires = expiresIso !== undefined;
    const setReason = item.reason !== undefined;
    const [updated] = await tx.unsafe<RawAllocRow[]>(
      `UPDATE public.enterprise_member_allocations
       SET
         allocated_atoms = $1::bigint,
         expires_at = CASE WHEN $2::boolean THEN $3::timestamptz ELSE expires_at END,
         reason = CASE WHEN $4::boolean THEN $5::text ELSE reason END,
         allocation_version = $6::bigint
       WHERE id = $7::uuid
       RETURNING ${ALLOC_RETURNING}`,
      [
        item.allocatedAtoms.toString(),
        setExpires,
        expiresIso ?? null,
        setReason,
        item.reason ?? null,
        nextVer.toString(),
        existing.id,
      ],
    );
    return mapAllocRow(updated!);
  }

  const [verRow] = await tx<{ max_ver: string }[]>`
    SELECT coalesce(max(allocation_version), 0)::text AS max_ver
    FROM public.enterprise_member_allocations
    WHERE organization_id = ${organizationId}::uuid
      AND user_id = ${item.userId}::uuid
  `;
  const nextVer = B.toBigInt(verRow?.max_ver ?? "0", "max_ver") + 1n;
  const id = fastUuidV7();
  const [inserted] = await tx.unsafe<RawAllocRow[]>(
    `INSERT INTO public.enterprise_member_allocations (
       id, organization_id, user_id, currency, allocated_atoms, spent_atoms,
       expires_at, reason, allocation_version
     )
     VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4, $5::bigint, 0,
       $6::timestamptz, $7, $8::bigint
     )
     RETURNING ${ALLOC_RETURNING}`,
    [
      id,
      organizationId,
      item.userId,
      currency,
      item.allocatedAtoms.toString(),
      expiresIso ?? null,
      item.reason ?? null,
      nextVer.toString(),
    ],
  );
  return mapAllocRow(inserted!);
}

async function assertTeamOrgInTx(tx: SQL, organizationId: string): Promise<void> {
  const [org] = await tx<{ kind: string }[]>`
    SELECT kind
    FROM public.organizations
    WHERE id = ${organizationId}::uuid
  `;
  if (!org) {
    throw new B.BillingError("ORGANIZATION_NOT_FOUND", "Organization not found", 404);
  }
  if (org.kind === "PERSONAL") {
    throw new B.BillingError(
      "PERSONAL_ORG_SINGLE_OWNER",
      "Personal organizations do not support member quota allocations",
      400,
    );
  }
}

export async function upsertMemberAllocation(
  db: SQL,
  quotaGuard: B.QuotaGuard | null,
  input: UpsertMemberAllocationInput,
): Promise<{ allocation: MemberAllocationRecord; snapshot: B.HydratedMemberAllocation }> {
  assertPositiveAllocationAtoms(input.allocatedAtoms);
  const result = await db.begin("isolation level read committed", async (tx) => {
    await assertTeamOrgInTx(tx, input.organizationId);
    const wallet = (await lockWalletsAsc(tx, [input.organizationId])).get(input.organizationId)!;
    return upsertOneInTx(tx, input.organizationId, wallet.currency, input);
  });
  if (quotaGuard) {
    await quotaGuard.syncMemberAllocation(result.snapshot);
  }
  return result;
}

export async function updateMemberAllocation(
  db: SQL,
  quotaGuard: B.QuotaGuard | null,
  input: UpdateMemberAllocationInput,
): Promise<{ allocation: MemberAllocationRecord; snapshot: B.HydratedMemberAllocation }> {
  if (input.allocatedAtoms !== undefined) {
    assertPositiveAllocationAtoms(input.allocatedAtoms);
  }
  const expiresIso = normalizeExpiresAt(input.expiresAt);
  if (
    input.allocatedAtoms === undefined &&
    expiresIso === undefined &&
    input.reason === undefined
  ) {
    throw new B.BillingError("INVALID_ARGUMENT", "At least one allocation field is required", 400);
  }
  const result = await db.begin("isolation level read committed", async (tx) => {
    await lockWalletsAsc(tx, [input.organizationId]);
    const [existing] = await tx<
      {
        id: string;
        spent_atoms: string;
        allocated_atoms: string;
        allocation_version: string;
        revoked_at: string | null;
      }[]
    >`
      SELECT id, spent_atoms::text, allocated_atoms::text, allocation_version::text, revoked_at
      FROM public.enterprise_member_allocations
      WHERE id = ${input.allocationId}::uuid
        AND organization_id = ${input.organizationId}::uuid
      FOR UPDATE
    `;
    if (!existing) {
      throw new B.BillingError("ALLOCATION_NOT_FOUND", "Member allocation not found", 404);
    }
    if (existing.revoked_at !== null) {
      throw new B.BillingError(
        "ALLOCATION_REVOKED",
        "Cannot modify a revoked member allocation",
        409,
      );
    }
    const spent = B.toBigInt(existing.spent_atoms, "spent_atoms");
    const nextAllocated =
      input.allocatedAtoms ?? B.toBigInt(existing.allocated_atoms, "allocated_atoms");
    if (nextAllocated < spent) {
      throw new B.BillingError(
        "ALLOCATION_BELOW_SPENT",
        "allocated_atoms cannot be less than current spent_atoms",
        409,
      );
    }
    const nextVer = B.toBigInt(existing.allocation_version, "allocation_version") + 1n;
    const [updated] = await tx.unsafe<RawAllocRow[]>(
      `UPDATE public.enterprise_member_allocations
       SET
         allocated_atoms = $1::bigint,
         expires_at = CASE WHEN $2::boolean THEN $3::timestamptz ELSE expires_at END,
         reason = CASE WHEN $4::boolean THEN $5::text ELSE reason END,
         allocation_version = $6::bigint
       WHERE id = $7::uuid
       RETURNING ${ALLOC_RETURNING}`,
      [
        nextAllocated.toString(),
        expiresIso !== undefined,
        expiresIso ?? null,
        input.reason !== undefined,
        input.reason ?? null,
        nextVer.toString(),
        existing.id,
      ],
    );
    return mapAllocRow(updated!);
  });
  if (quotaGuard) {
    await quotaGuard.syncMemberAllocation(result.snapshot);
  }
  return result;
}

export async function batchUpsertMemberAllocations(
  db: SQL,
  quotaGuard: B.QuotaGuard | null,
  input: BatchUpsertMemberAllocationsInput,
): Promise<{
  allocations: MemberAllocationRecord[];
  snapshots: B.HydratedMemberAllocation[];
}> {
  if (input.items.length === 0) {
    throw new B.BillingError("INVALID_ARGUMENT", "items must not be empty", 400);
  }
  const seenUsers = new Set<string>();
  for (const item of input.items) {
    assertPositiveAllocationAtoms(item.allocatedAtoms);
    if (seenUsers.has(item.userId)) {
      throw new B.BillingError(
        "DUPLICATE_MEMBER",
        `Duplicate user_id in batch: ${item.userId}`,
        400,
      );
    }
    seenUsers.add(item.userId);
  }
  const sorted = [...input.items].sort((a, b) => B.cmpAsc(a.userId, b.userId));
  const results = await db.begin("isolation level read committed", async (tx) => {
    await assertTeamOrgInTx(tx, input.organizationId);
    const wallet = (await lockWalletsAsc(tx, [input.organizationId])).get(input.organizationId)!;
    const out: { allocation: MemberAllocationRecord; snapshot: B.HydratedMemberAllocation }[] = [];
    for (const item of sorted) {
      out.push(await upsertOneInTx(tx, input.organizationId, wallet.currency, item));
    }
    return out;
  });
  const snapshots = results.map((r) => r.snapshot);
  if (quotaGuard && snapshots.length > 0) {
    await Promise.all(snapshots.map((s) => quotaGuard.syncMemberAllocation(s)));
  }
  return {
    allocations: results.map((r) => r.allocation),
    snapshots,
  };
}

export async function revokeMemberAllocation(
  db: SQL,
  quotaGuard: B.QuotaGuard | null,
  input: RevokeMemberAllocationInput,
): Promise<{
  revoked: boolean;
  allocation: MemberAllocationRecord;
  snapshot: B.HydratedMemberAllocation;
}> {
  const result = await db.begin("isolation level read committed", async (tx) => {
    await lockWalletsAsc(tx, [input.organizationId]);
    const [existing] = await tx.unsafe<RawAllocRow[]>(
      `SELECT ${ALLOC_RETURNING}
       FROM public.enterprise_member_allocations
       WHERE id = $1::uuid AND organization_id = $2::uuid
       FOR UPDATE`,
      [input.allocationId, input.organizationId],
    );
    if (!existing) {
      throw new B.BillingError("ALLOCATION_NOT_FOUND", "Member allocation not found", 404);
    }
    if (existing.revoked_at !== null) {
      return { revoked: false, ...mapAllocRow(existing) };
    }
    const nextVer = B.toBigInt(existing.allocation_version, "allocation_version") + 1n;
    const [updated] = await tx.unsafe<RawAllocRow[]>(
      `UPDATE public.enterprise_member_allocations
       SET
         revoked_at = now(),
         revoked_by_user_id = $1::uuid,
         reason = COALESCE($2::text, reason),
         allocation_version = $3::bigint
       WHERE id = $4::uuid
       RETURNING ${ALLOC_RETURNING}`,
      [input.actorUserId ?? null, input.reason ?? null, nextVer.toString(), existing.id],
    );
    return { revoked: true, ...mapAllocRow(updated!) };
  });
  if (quotaGuard) {
    await quotaGuard.syncMemberAllocation(result.snapshot);
  }
  return result;
}

export async function revokeActiveMemberAllocationInTx(
  tx: SQL,
  input: {
    readonly organizationId: string;
    readonly userId: string;
    readonly actorUserId?: string | null | undefined;
    readonly reason?: string | null | undefined;
  },
): Promise<{
  readonly revoked: boolean;
  readonly snapshot: B.HydratedMemberAllocation | null;
}> {
  const [existing] = await tx.unsafe<RawAllocRow[]>(
    `SELECT ${ALLOC_RETURNING}
     FROM public.enterprise_member_allocations
     WHERE organization_id = $1::uuid
       AND user_id = $2::uuid
       AND revoked_at IS NULL
     FOR UPDATE`,
    [input.organizationId, input.userId],
  );
  if (!existing) {
    return { revoked: false, snapshot: null };
  }
  const nextVer = B.toBigInt(existing.allocation_version, "allocation_version") + 1n;
  const [updated] = await tx.unsafe<RawAllocRow[]>(
    `UPDATE public.enterprise_member_allocations
     SET
       revoked_at = now(),
       revoked_by_user_id = $1::uuid,
       reason = COALESCE($2::text, reason),
       allocation_version = $3::bigint
     WHERE id = $4::uuid
     RETURNING ${ALLOC_RETURNING}`,
    [input.actorUserId ?? null, input.reason ?? null, nextVer.toString(), existing.id],
  );
  return { revoked: true, snapshot: mapAllocRow(updated!).snapshot };
}
