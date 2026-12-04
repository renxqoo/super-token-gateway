import { createHmac } from "node:crypto";
import { GatewayError } from "@gateway/contracts";
import type { apiKeyRecords } from "./db/schema.ts";

export function derivePlaygroundKey(keyId: string, securityToken: string | undefined): string {
  if (!securityToken) {
    throw new GatewayError(502, "gateway_credential_missing", "Missing gateway token for security");
  }
  const digest = createHmac("sha256", securityToken)
    .update("stg-console/playground-key/v1\0")
    .update(keyId)
    .digest("base64url");
  return `sk_${digest}`;
}

export function requireUsablePlaygroundKey(
  record: typeof apiKeyRecords.$inferSelect,
  spendLimit: string | null,
) {
  if (
    !record.enabled ||
    record.revokedAt ||
    !record.expiresAt ||
    record.expiresAt.getTime() <= Date.now() ||
    (spendLimit !== null &&
      (record.spendLimitAtoms === null || BigInt(record.spendLimitAtoms) > BigInt(spendLimit)))
  ) {
    throw new GatewayError(403, "forbidden", "Playground session key is no longer permitted");
  }
}
