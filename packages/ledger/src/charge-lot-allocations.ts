import { sql } from "drizzle-orm";
import { billingCharges } from "./schema.ts";
import type { ChargeLotAllocation } from "./types.ts";

export function normalizeChargeLotAllocations(
  lotAllocations: readonly ChargeLotAllocation[] | null | undefined,
  primaryLotId: string | null | undefined,
  fundedAtoms: string | bigint,
): ChargeLotAllocation[] {
  if (lotAllocations && lotAllocations.length > 0) {
    return lotAllocations.map((entry) => ({ ...entry }));
  }
  const funded = typeof fundedAtoms === "bigint" ? fundedAtoms : BigInt(fundedAtoms);
  if (primaryLotId && funded > 0n) {
    return [
      {
        lot_id: primaryLotId,
        amount_atoms: funded.toString(),
        refunded_atoms: "0",
      },
    ];
  }
  return [];
}

export function effectiveChargeLotAllocationsSql() {
  return sql<ChargeLotAllocation[]>`CASE
    WHEN ${billingCharges.primaryLotId} IS NOT NULL
      AND ${billingCharges.lotAllocations} = '[]'::jsonb
      AND ${billingCharges.fundedAtoms} > 0
    THEN jsonb_build_array(
      jsonb_build_object(
        'lot_id', ${billingCharges.primaryLotId}::text,
        'amount_atoms', ${billingCharges.fundedAtoms}::text,
        'refunded_atoms', '0'
      )
    )
    ELSE ${billingCharges.lotAllocations}
  END`;
}
