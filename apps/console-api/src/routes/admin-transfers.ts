import type { Hono } from "hono";
import { eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  assertKnownQueryParameters,
  GatewayError,
  type TransferReceipt,
  type AdminTransfer,
} from "@gateway/contracts";
import { recordAuditLog } from "../auth.ts";
import { billingAccounts, organizations, users, type ConsoleDrizzle } from "../db/schema.ts";
import {
  currencySchema,
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  positiveDecimalSchema,
  resolveAtomsAmount,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const id = z.uuid().toLowerCase();
const transferSchema = z.strictObject({
  external_ref: id,
  source_user_id: id,
  target_user_id: id,
  source_account_id: id,
  target_account_id: id,
  currency: currencySchema,
  amount_decimal: positiveDecimalSchema,
  reason: z.string().trim().min(1).max(500),
});

function transferAccounts(orm: Pick<ConsoleDrizzle, "select">, ids: string[], lock = false) {
  const query = orm
    .select({
      account: billingAccounts,
      owner: organizations.ownerUserId,
      status: organizations.status,
      userStatus: users.status,
    })
    .from(billingAccounts)
    .innerJoin(organizations, eq(organizations.id, billingAccounts.orgId))
    .innerJoin(users, eq(users.id, organizations.ownerUserId))
    .where(inArray(billingAccounts.id, ids))
    .orderBy(billingAccounts.id);
  return lock ? query.for("share") : query;
}

function requireActive(row: Awaited<ReturnType<typeof transferAccounts>>[number]) {
  if (!row.account.enabled || row.status !== "ACTIVE" || row.userStatus !== "ACTIVE")
    throw new GatewayError(409, "account_disabled", "Inactive transfer account");
}

async function describeTransfers(
  deps: ConsoleDeps,
  items: TransferReceipt[],
): Promise<AdminTransfer[]> {
  if (!items.length) return [];
  const [accounts, people] = await Promise.all([
    deps.orm
      .select({
        id: billingAccounts.id,
        gateway: billingAccounts.gatewayBillingAccountId,
        name: billingAccounts.name,
      })
      .from(billingAccounts)
      .where(
        inArray(
          billingAccounts.gatewayBillingAccountId,
          items.flatMap((i) => [i.source_account_id, i.target_account_id]),
        ),
      ),
    deps.orm
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(
        inArray(
          users.id,
          items.flatMap((i) => [i.source_user_id, i.target_user_id, i.actor_id]),
        ),
      ),
  ]);
  const names = new Map(accounts.map((a) => [a.gateway, a]));
  const emails = new Map(people.map((u) => [u.id, u.email]));
  return items.map((item) => {
    const source = names.get(item.source_account_id);
    const target = names.get(item.target_account_id);
    return {
      ...item,
      source_account_id: source?.id ?? item.source_account_id,
      target_account_id: target?.id ?? item.target_account_id,
      source_account_name: source?.name ?? item.source_account_id,
      target_account_name: target?.name ?? item.target_account_id,
      actor_email: emails.get(item.actor_id) ?? item.actor_id,
      source_email: emails.get(item.source_user_id) ?? item.source_user_id,
      target_email: emails.get(item.target_user_id) ?? item.target_user_id,
    };
  });
}

export function registerAdminTransferRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps) {
  app.get("/finance/transfers", async (c) => {
    assertKnownQueryParameters(c.req.query(), ["limit", "offset", "reference"]);
    const { limit, offset } = parseLimitOffset(c);
    const reference = c.req.query("reference")?.trim();
    const { items } = await deps.gateway.ext.listTransfers({
      limit: String(limit),
      offset: String(offset),
      reference: reference ? parseUuid(reference, "reference") : undefined,
    });
    return c.json({ items: await describeTransfers(deps, items), limit, offset });
  });

  app.get("/finance/billing-accounts/:billingAccountId/transfer-balance", async (c) => {
    const accountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await deps.sync.admission.ensureBillingAccountSynced(accountId);
    const [row] = await transferAccounts(deps.orm, [accountId]);
    if (!row) throw new GatewayError(404, "not_found", "Billing account not found");
    requireActive(row);
    const { account } = row;
    return c.json(
      await deps.gateway.ext.transferBalance(account.gatewayBillingAccountId, account.currency),
    );
  });

  app.post("/finance/transfers", async (c) => {
    const actor = c.get("user");
    const body = await parseJsonBody(c, transferSchema);
    if (body.source_user_id === body.target_user_id)
      throw new GatewayError(400, "validation_error", "Transfer users must differ");
    if (body.source_account_id === body.target_account_id)
      throw new GatewayError(400, "validation_error", "Transfer accounts must differ");
    const amount = resolveAtomsAmount(undefined, body.amount_decimal, {
      field: "amount",
      allowNegative: false,
      allowZero: false,
    });
    await Promise.all([
      deps.sync.admission.ensureBillingAccountSynced(body.source_account_id),
      deps.sync.admission.ensureBillingAccountSynced(body.target_account_id),
    ]);
    return deps.orm.transaction(async (tx) => {
      const rows = await transferAccounts(
        tx,
        [body.source_account_id, body.target_account_id],
        true,
      );
      function check(accountId: string, userId: string) {
        const row = rows.find((r) => r.account.id === accountId);
        if (!row || row.owner !== userId)
          throw new GatewayError(
            400,
            "validation_error",
            "Billing account does not belong to selected owner",
          );
        requireActive(row);
        if (row.account.currency !== body.currency)
          throw new GatewayError(
            400,
            "currency_mismatch",
            "Transfer accounts must have the same currency",
          );
        return row.account;
      }
      const source = check(body.source_account_id, body.source_user_id);
      const target = check(body.target_account_id, body.target_user_id);
      const receipt = await deps.gateway.ext.transferWallet({
        actor_id: actor.id,
        external_ref: body.external_ref,
        source_user_id: body.source_user_id,
        target_user_id: body.target_user_id,
        source_account_id: source.gatewayBillingAccountId,
        target_account_id: target.gatewayBillingAccountId,
        amount_atoms: amount,
        currency: body.currency,
        reason: body.reason,
      });
      await recordAuditLog(tx, {
        actor,
        action: "admin.finance.transfer",
        targetType: "wallet_transfer",
        targetId: receipt.id,
        metadata: { ...body, replayed: receipt.replayed },
      });
      return c.json({ id: receipt.id, replayed: receipt.replayed });
    });
  });
}
