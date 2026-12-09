import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { apiKeyRecords, type ConsoleDrizzle } from "../db/schema.ts";
import { cidrSchema, nonNegativeAtomsSchema, operationEnum } from "./shared.ts";

export const createApiKeySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    member_id: z.uuid().optional(),
    role: z.enum(["ADMIN", "BILLING", "INVOKER", "VIEWER"]).default("INVOKER"),
    allowed_cidrs: z.array(cidrSchema).max(100).default([]),
    models: z.array(z.string().min(1).max(150)).max(1000).default([]),
    operations: z.array(operationEnum).max(32).default([]),
    rpm: z.number().int().min(1).max(10_000_000).nullable().optional(),
    tpm: z.number().int().min(1).max(9_007_199_254_740_991).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    spend_limit_atoms: nonNegativeAtomsSchema.nullable().optional(),
    spend_limit_window: z.enum(["LIFETIME", "DAILY", "MONTHLY"]).default("LIFETIME"),
  })
  .strict();

export const updateApiKeySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    allowed_cidrs: z.array(cidrSchema).max(100).optional(),
    models: z.array(z.string().min(1).max(150)).max(1000).optional(),
    operations: z.array(operationEnum).max(32).optional(),
    rpm: z.number().int().min(1).max(10_000_000).nullable().optional(),
    tpm: z.number().int().min(1).max(9_007_199_254_740_991).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
    enabled: z.boolean().optional(),
    expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
    spend_limit_atoms: nonNegativeAtomsSchema.nullable().optional(),
    spend_limit_window: z.enum(["LIFETIME", "DAILY", "MONTHLY"]).optional(),
  })
  .strict();

export function requireDeveloperKeyRole(role: typeof apiKeyRecords.$inferSelect.role): void {
  if (role !== "INVOKER" && role !== "VIEWER") {
    throw new GatewayError(
      403,
      "forbidden",
      "DEVELOPER role can only manage INVOKER or VIEWER API keys",
    );
  }
}

export async function lockClientKeyScope(
  tx: Pick<ConsoleDrizzle, "execute">,
  billingAccountId: string,
  userId: string,
) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(88421201, hashtext(${`${billingAccountId}:${userId}`}))`,
  );
}

export async function requireDeveloperKeyCapacity(
  tx: Pick<ConsoleDrizzle, "select">,
  {
    billingAccountId,
    userId,
    enterpriseMemberId,
    maximum,
    expiryChange,
  }: {
    billingAccountId: string;
    userId: string;
    enterpriseMemberId: string | null;
    maximum: number;
    expiryChange?: { previous: Date; next: Date | null };
  },
): Promise<void> {
  const [count] = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(apiKeyRecords)
    .where(
      and(
        eq(apiKeyRecords.billingAccountId, billingAccountId),
        enterpriseMemberId
          ? eq(apiKeyRecords.enterpriseMemberId, enterpriseMemberId)
          : eq(apiKeyRecords.createdBy, userId),
        isNull(apiKeyRecords.revokedAt),
        or(
          isNull(apiKeyRecords.expiresAt),
          gt(apiKeyRecords.expiresAt, sql`statement_timestamp()`),
        ),
        expiryChange
          ? sql`${expiryChange.previous.toISOString()}::timestamptz <= statement_timestamp()`
          : undefined,
        expiryChange?.next
          ? sql`${expiryChange.next.toISOString()}::timestamptz > statement_timestamp()`
          : undefined,
      ),
    );
  if (Number(count?.total ?? 0) >= maximum) {
    throw new GatewayError(
      403,
      "key_limit_exceeded",
      "Active API key limit reached for DEVELOPER role in this billing account",
    );
  }
}
