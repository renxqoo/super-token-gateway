import { eq, sql } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { upstreamAccounts, type ConsoleDrizzle } from "./db/schema.ts";
import type { GatewayClient } from "./gateway-client.ts";
import { errMsg, LOCK_NS, type EntityLocker } from "./sync-state.ts";

export function createUpstreamAccountSync(gateway: GatewayClient, withEntityLock: EntityLocker) {
  async function updateUpstreamAccount(
    accountId: string,
    body: {
      name?: string | undefined;
      state?: (typeof upstreamAccounts.$inferSelect)["state"] | undefined;
      expected_state?: (typeof upstreamAccounts.$inferSelect)["state"] | undefined;
    },
  ) {
    return withEntityLock(LOCK_NS.account, accountId, async (orm) => {
      const [existing] = await orm
        .select()
        .from(upstreamAccounts)
        .where(eq(upstreamAccounts.id, accountId));
      if (!existing) throw new GatewayError(404, "not_found", "Upstream account not found");
      const [changed] = await orm
        .update(upstreamAccounts)
        .set({
          ...(body.name !== undefined && body.name !== existing.name
            ? { name: body.name, gatewayName: null }
            : {}),
          ...(body.state !== undefined ? { pendingState: body.state } : {}),
          ...(body.expected_state !== undefined || body.state !== undefined
            ? { expectedState: body.expected_state ?? null }
            : {}),
          desiredRevision: existing.desiredRevision + 1,
          syncStatus: "PENDING",
          updatedAt: sql`now()`,
        })
        .where(eq(upstreamAccounts.id, accountId))
        .returning();
      try {
        return await applyUpstreamAccount(orm, changed!);
      } catch (err) {
        if (err instanceof GatewayError && err.status >= 400 && err.status < 500) {
          await orm
            .update(upstreamAccounts)
            .set({
              name: existing.name,
              gatewayName: existing.gatewayName,
              pendingState: existing.pendingState,
              expectedState: existing.expectedState,
              desiredRevision: existing.desiredRevision,
              syncStatus: existing.syncStatus,
              lastSyncError: existing.lastSyncError,
              updatedAt: sql`now()`,
            })
            .where(eq(upstreamAccounts.id, accountId));
        }
        throw err;
      }
    });
  }

  async function ensureUpstreamAccountSynced(orm: ConsoleDrizzle, accountId: string) {
    const [account] = await orm
      .select()
      .from(upstreamAccounts)
      .where(eq(upstreamAccounts.id, accountId));
    if (!account) throw new GatewayError(404, "not_found", "Upstream account not found");
    if (account.syncStatus === "SYNCED" && account.syncedRevision >= account.desiredRevision)
      return account;
    return applyUpstreamAccount(orm, account);
  }

  function syncUpstreamAccount(accountId: string) {
    return withEntityLock(LOCK_NS.account, accountId, (orm) =>
      ensureUpstreamAccountSynced(orm, accountId),
    );
  }

  function adjustSupplierBalance(
    accountId: string,
    input: Parameters<GatewayClient["adjustSupplierBalance"]>[1],
  ) {
    return withEntityLock(LOCK_NS.account, accountId, async (orm) => {
      const account = await ensureUpstreamAccountSynced(orm, accountId);
      const receipt = await gateway.adjustSupplierBalance(accountId, input);
      const state = receipt.replayed
        ? (await gateway.listUpstreamAccounts()).items.find((item) => item.id === accountId)?.state
        : receipt.account_state;
      if (state !== undefined && state !== account.state) {
        await orm
          .update(upstreamAccounts)
          .set({ state, updatedAt: sql`now()` })
          .where(eq(upstreamAccounts.id, accountId));
      }
      return receipt;
    });
  }

  async function applyUpstreamAccount(
    orm: ConsoleDrizzle,
    account: typeof upstreamAccounts.$inferSelect,
  ) {
    const targetRev = account.desiredRevision;
    const name = account.gatewayName ?? account.name;
    const state =
      account.pendingState ?? (account.syncedRevision === 0 ? account.state : undefined);
    try {
      const res = await gateway
        .upsertUpstreamAccount({
          id: account.id,
          name,
          ...(state !== undefined ? { state } : {}),
          ...(account.expectedState ? { expected_state: account.expectedState } : {}),
          source_revision: targetRev,
        })
        .catch(async (err: unknown) => {
          if (
            err instanceof GatewayError &&
            err.code === "reconcile_required_conflict" &&
            state !== undefined
          ) {
            const remote = await gateway.listUpstreamAccounts();
            const applied = remote.items.find((item) => item.id === account.id);
            if (
              applied?.source_revision === targetRev &&
              applied.state === state &&
              applied.name === name
            ) {
              return applied;
            }
          }
          throw err;
        });
      const [updated] = await orm
        .update(upstreamAccounts)
        .set({
          state: res.state,
          pendingState: null,
          expectedState: null,
          syncedRevision: targetRev,
          syncStatus: "SYNCED",
          lastSyncError: null,
          updatedAt: sql`now()`,
        })
        .where(eq(upstreamAccounts.id, account.id))
        .returning();
      return updated ?? account;
    } catch (err) {
      await orm
        .update(upstreamAccounts)
        .set({
          syncStatus: "FAILED",
          lastSyncError: errMsg(err),
          updatedAt: sql`now()`,
        })
        .where(eq(upstreamAccounts.id, account.id));
      throw err;
    }
  }

  return { syncUpstreamAccount, updateUpstreamAccount, adjustSupplierBalance };
}
