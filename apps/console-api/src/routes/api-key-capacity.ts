import { and, eq, gt, isNull, or, sql } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { apiKeyRecords, type ConsoleDrizzle } from "../db/schema.ts";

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
