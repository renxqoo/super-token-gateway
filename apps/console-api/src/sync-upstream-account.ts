import { eq, sql } from "drizzle-orm";
import { GatewayError } from "@gateway/contracts";
import { upstreamAccounts, type ConsoleDrizzle } from "./db/schema.ts";
import type { GatewayClient } from "./gateway-client.ts";
import type { GatewayUpstreamAccountView } from "./gateway-client-types.ts";
import { errMsg, isStaleRevisionError, LOCK_NS, type EntityLocker } from "./sync-state.ts";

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
      const saved = await readUpstreamAccount(orm, accountId);
      const existing =
        body.name === undefined && saved.pendingName !== null
          ? await ensureUpstreamAccountSynced(orm, saved)
          : saved;
      const [changed] = await orm
        .update(upstreamAccounts)
        .set({
          ...(body.name !== undefined ? { pendingName: body.name } : {}),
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
              pendingName: existing.pendingName,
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

  async function readUpstreamAccount(orm: ConsoleDrizzle, accountId: string) {
    const [account] = await orm
      .select()
      .from(upstreamAccounts)
      .where(eq(upstreamAccounts.id, accountId));
    if (!account) throw new GatewayError(404, "not_found", "Upstream account not found");
    return account;
  }

  async function ensureUpstreamAccountSynced(
    orm: ConsoleDrizzle,
    account: typeof upstreamAccounts.$inferSelect,
  ) {
    if (account.syncStatus === "SYNCED" && account.syncedRevision >= account.desiredRevision)
      return account;
    try {
      return await applyUpstreamAccount(orm, account);
    } catch (err) {
      const staleRevision = isStaleRevisionError(err);
      const rejectedName =
        account.pendingName !== null && err instanceof GatewayError && err.code === "conflict";
      if (!staleRevision && !rejectedName) throw err;
      const { items } = await gateway.listUpstreamAccounts();
      const remote = items.find(({ id }) => id === account.id);
      if (!remote || (staleRevision && remote.source_revision <= account.desiredRevision))
        throw err;
      return confirmUpstreamAccount(orm, remote);
    }
  }

  function syncUpstreamAccount(accountId: string) {
    return withEntityLock(LOCK_NS.account, accountId, async (orm) =>
      ensureUpstreamAccountSynced(orm, await readUpstreamAccount(orm, accountId)),
    );
  }

  function adjustSupplierBalance(
    accountId: string,
    input: Parameters<GatewayClient["adjustSupplierBalance"]>[1],
  ) {
    return withEntityLock(LOCK_NS.account, accountId, async (orm) => {
      const account = await ensureUpstreamAccountSynced(
        orm,
        await readUpstreamAccount(orm, accountId),
      );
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
    const state = account.pendingState;
    try {
      const remote = await gateway.upsertUpstreamAccount({
        id: account.id,
        ...(account.pendingName !== null ? { name: account.pendingName } : {}),
        ...(state !== null ? { state } : {}),
        ...(account.expectedState ? { expected_state: account.expectedState } : {}),
        source_revision: targetRev,
      });
      return await confirmUpstreamAccount(orm, remote);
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

  async function confirmUpstreamAccount(orm: ConsoleDrizzle, remote: GatewayUpstreamAccountView) {
    const [updated] = await orm
      .update(upstreamAccounts)
      .set({
        name: remote.name,
        pendingName: null,
        state: remote.state,
        pendingState: null,
        expectedState: null,
        desiredRevision: remote.source_revision,
        syncedRevision: remote.source_revision,
        syncStatus: "SYNCED",
        lastSyncError: null,
        updatedAt: sql`now()`,
      })
      .where(eq(upstreamAccounts.id, remote.id))
      .returning();
    if (!updated) throw new GatewayError(404, "not_found", "Upstream account not found");
    return updated;
  }

  return { syncUpstreamAccount, updateUpstreamAccount, adjustSupplierBalance };
}
