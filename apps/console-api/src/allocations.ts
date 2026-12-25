import {
  batchUpsertMemberAllocations,
  revokeMemberAllocation,
  updateMemberAllocation,
  upsertMemberAllocation,
  type MemberAllocationRecord,
  type QuotaGuard,
} from "@gateway/billing";
import type { SQL } from "bun";
import { TS_ISO_FMT, writeAuditLog } from "./http.ts";

export type AllocationQueryRow = {
  id: string;
  organization_id: string;
  user_id: string;
  user_email: string | null;
  user_name: string | null;
  currency: string;
  allocated_atoms: string;
  spent_atoms: string;
  expires_at: string | null;
  revoked_at: string | null;
  revoked_by_user_id: string | null;
  reason: string | null;
  allocation_version: string;
  created_at: string;
};

export type MappedAllocationRow = AllocationQueryRow & {
  remaining_atoms: string;
  overspent_atoms: string;
};

export function mapAllocationRow(row: AllocationQueryRow): MappedAllocationRow {
  const allocated = BigInt(row.allocated_atoms);
  const spent = BigInt(row.spent_atoms);
  const remaining = allocated > spent ? allocated - spent : 0n;
  const overspent = spent > allocated ? spent - allocated : 0n;
  return {
    id: row.id,
    organization_id: row.organization_id,
    user_id: row.user_id,
    user_email: row.user_email,
    user_name: row.user_name,
    currency: row.currency,
    allocated_atoms: row.allocated_atoms,
    spent_atoms: row.spent_atoms,
    remaining_atoms: remaining.toString(),
    overspent_atoms: overspent.toString(),
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
    revoked_by_user_id: row.revoked_by_user_id,
    reason: row.reason,
    allocation_version: row.allocation_version,
    created_at: row.created_at,
  };
}

export function withAllocationOverspent<T extends { allocated_atoms: string; spent_atoms: string }>(
  allocation: T,
): T & { overspent_atoms: string } {
  const allocated = BigInt(allocation.allocated_atoms);
  const spent = BigInt(allocation.spent_atoms);
  return {
    ...allocation,
    overspent_atoms: (spent > allocated ? spent - allocated : 0n).toString(),
  };
}

export async function queryOrgAllocations(
  db: SQL,
  params: {
    readonly organizationId: string;
    readonly includeRevoked: boolean;
    readonly filterUserId?: string | null | undefined;
  },
): Promise<MappedAllocationRow[]> {
  const filterUserId = params.filterUserId ?? null;
  const rows = await db<AllocationQueryRow[]>`
    SELECT
      a.id,
      a.organization_id,
      a.user_id,
      u.email AS user_email,
      u.name AS user_name,
      a.currency,
      a.allocated_atoms::text,
      a.spent_atoms::text,
      to_char(a.expires_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS expires_at,
      to_char(a.revoked_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS revoked_at,
      a.revoked_by_user_id,
      a.reason,
      a.allocation_version::text,
      to_char(a.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
    FROM public.enterprise_member_allocations a
    LEFT JOIN public.users u ON u.id = a.user_id
    WHERE a.organization_id = ${params.organizationId}::uuid
      AND (${params.includeRevoked}::boolean OR a.revoked_at IS NULL)
      AND (${filterUserId}::uuid IS NULL OR a.user_id = ${filterUserId}::uuid)
    ORDER BY a.created_at DESC, a.id DESC
  `;
  return rows.map(mapAllocationRow);
}

export async function upsertOrgMemberAllocationWithAudit(
  db: SQL,
  quotaGuard: QuotaGuard,
  params: {
    readonly organizationId: string;
    readonly userId: string;
    readonly actorUserId: string;
    readonly allocatedAtoms: bigint;
    readonly expiresAt?: string | null | undefined;
    readonly reason?: string | null | undefined;
    readonly ip: string | null;
  },
): Promise<MemberAllocationRecord & { overspent_atoms: string }> {
  const { allocation } = await upsertMemberAllocation(db, quotaGuard, {
    organizationId: params.organizationId,
    userId: params.userId,
    actorUserId: params.actorUserId,
    allocatedAtoms: params.allocatedAtoms,
    expiresAt: params.expiresAt,
    reason: params.reason,
  });
  await writeAuditLog(db, {
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    action: "member_allocation.upsert",
    targetType: "member_allocation",
    targetId: allocation.id,
    payload: {
      user_id: allocation.user_id,
      allocated_atoms: allocation.allocated_atoms,
      expires_at: allocation.expires_at,
      reason: allocation.reason,
    },
    ip: params.ip,
  });
  return withAllocationOverspent(allocation);
}

export async function batchUpsertOrgMemberAllocationsWithAudit(
  db: SQL,
  quotaGuard: QuotaGuard,
  params: {
    readonly organizationId: string;
    readonly actorUserId: string;
    readonly items: readonly {
      readonly userId: string;
      readonly allocatedAtoms: bigint;
      readonly expiresAt?: string | null | undefined;
      readonly reason?: string | null | undefined;
    }[];
    readonly ip: string | null;
  },
): Promise<(MemberAllocationRecord & { overspent_atoms: string })[]> {
  const { allocations } = await batchUpsertMemberAllocations(db, quotaGuard, {
    organizationId: params.organizationId,
    actorUserId: params.actorUserId,
    items: params.items,
  });
  await writeAuditLog(db, {
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    action: "member_allocation.batch_upsert",
    targetType: "organization",
    targetId: params.organizationId,
    payload: {
      count: allocations.length,
      user_ids: allocations.map((a) => a.user_id),
    },
    ip: params.ip,
  });
  return allocations.map(withAllocationOverspent);
}

export async function updateOrgMemberAllocationWithAudit(
  db: SQL,
  quotaGuard: QuotaGuard,
  params: {
    readonly organizationId: string;
    readonly allocationId: string;
    readonly actorUserId: string;
    readonly allocatedAtoms?: bigint | undefined;
    readonly expiresAt?: string | null | undefined;
    readonly reason?: string | null | undefined;
    readonly ip: string | null;
  },
): Promise<MemberAllocationRecord & { overspent_atoms: string }> {
  const { allocation } = await updateMemberAllocation(db, quotaGuard, {
    organizationId: params.organizationId,
    allocationId: params.allocationId,
    actorUserId: params.actorUserId,
    allocatedAtoms: params.allocatedAtoms,
    expiresAt: params.expiresAt,
    reason: params.reason,
  });
  await writeAuditLog(db, {
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    action: "member_allocation.update",
    targetType: "member_allocation",
    targetId: allocation.id,
    payload: {
      user_id: allocation.user_id,
      allocated_atoms: allocation.allocated_atoms,
      expires_at: allocation.expires_at,
      reason: allocation.reason,
    },
    ip: params.ip,
  });
  return withAllocationOverspent(allocation);
}

export async function revokeOrgMemberAllocationWithAudit(
  db: SQL,
  quotaGuard: QuotaGuard,
  params: {
    readonly organizationId: string;
    readonly allocationId: string;
    readonly actorUserId: string;
    readonly ip: string | null;
  },
): Promise<{
  readonly revoked: boolean;
  readonly allocation: MemberAllocationRecord & { overspent_atoms: string };
}> {
  const { revoked, allocation } = await revokeMemberAllocation(db, quotaGuard, {
    organizationId: params.organizationId,
    allocationId: params.allocationId,
    actorUserId: params.actorUserId,
  });
  await writeAuditLog(db, {
    actorUserId: params.actorUserId,
    organizationId: params.organizationId,
    action: "member_allocation.revoke",
    targetType: "member_allocation",
    targetId: allocation.id,
    payload: {
      user_id: allocation.user_id,
      revoked,
    },
    ip: params.ip,
  });
  return { revoked, allocation: withAllocationOverspent(allocation) };
}
