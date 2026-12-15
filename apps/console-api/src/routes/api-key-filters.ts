import { eq, gt, isNotNull, isNull, lte, or, sql, type SQL as DrizzleSQL } from "drizzle-orm";
import { apiKeyRecords } from "../db/schema.ts";
import type { GatewayClient } from "../gateway-client.ts";

export function applyApiKeyStatusAndModelFilters(
  conds: DrizzleSQL[],
  status: string | undefined,
  model: string | undefined,
): void {
  const now = new Date();
  if (status === "active") {
    conds.push(
      isNull(apiKeyRecords.revokedAt),
      eq(apiKeyRecords.enabled, true),
      or(isNull(apiKeyRecords.expiresAt), gt(apiKeyRecords.expiresAt, now))!,
    );
  } else if (status === "disabled") {
    conds.push(isNull(apiKeyRecords.revokedAt), eq(apiKeyRecords.enabled, false));
  } else if (status === "revoked") {
    conds.push(isNotNull(apiKeyRecords.revokedAt));
  } else if (status === "expired") {
    conds.push(isNull(apiKeyRecords.revokedAt), lte(apiKeyRecords.expiresAt, now));
  }
  if (model) {
    conds.push(
      sql`(cardinality(${apiKeyRecords.models}) = 0 OR ${model} = ANY(${apiKeyRecords.models}))`,
    );
  }
}

export async function fetchApiKeySpendBatch(
  gateway: GatewayClient,
  keys: Array<{ id: string; syncStatus: string; revokedAt: Date | null }>,
): Promise<Map<string, { spent_atoms: string; reserved_atoms: string }>> {
  const result = new Map<string, { spent_atoms: string; reserved_atoms: string }>();
  const eligible = keys.filter((k) => k.syncStatus === "SYNCED" && !k.revokedAt).slice(0, 100);
  await Promise.all(
    eligible.map(async (k) => {
      try {
        const spend = (await gateway.getApiKeySpend(k.id)) as {
          spent_atoms?: string;
          reserved_atoms?: string;
        };
        result.set(k.id, {
          spent_atoms: spend.spent_atoms ?? "0",
          reserved_atoms: spend.reserved_atoms ?? "0",
        });
      } catch {
        result.set(k.id, { spent_atoms: "0", reserved_atoms: "0" });
      }
    }),
  );
  return result;
}
