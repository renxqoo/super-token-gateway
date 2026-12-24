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
