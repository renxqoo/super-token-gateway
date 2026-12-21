import type { SQL } from "bun";
import { SETTLEMENT_LANES, walletLane, type SettlementLanes } from "./funds.ts";
import { MicroBatchQueue } from "./micro-batch.ts";

const MAX_TRACKED_ACCOUNTS = 4096;
const RECENT_MS = 2000;
const BUSY_COUNT = 3;

export async function lockWalletTurns(tx: SQL, wallets: readonly string[]) {
  if (!wallets.length) return;
  await tx`
    SELECT pg_advisory_xact_lock(88421209, slot)
    FROM (
      SELECT DISTINCT hashtext(lower(id)) AS slot
      FROM unnest(${wallets}::text[]) AS requested(id)
      ORDER BY slot
    ) ordered_wallets
  `;
}

export function createWalletBatches<
  I extends { request_id: string; billing_account_id?: string | null | undefined },
  O,
>(
  execute: (items: I[]) => Promise<(O | PromiseLike<O>)[]>,
  maxBatchSize: number,
  batchWindowMs: number,
  settlementLanes: SettlementLanes = SETTLEMENT_LANES,
) {
  const recent = new Map<string, { last: number; requests: Set<string> }>();
  function dispatch(items: I[]) {
    const now = performance.now();
    for (const { billing_account_id: id, request_id } of items) {
      if (!id) continue;
      const prev = recent.get(id);
      const requests = prev && now - prev.last <= RECENT_MS ? prev.requests : new Set<string>();
      if (requests.has(request_id)) continue;
      if (requests.size < BUSY_COUNT) requests.add(request_id);
      if (prev) recent.delete(id);
      else if (recent.size >= MAX_TRACKED_ACCOUNTS) recent.delete(recent.keys().next().value!);
      recent.set(id, { last: now, requests });
    }
    return execute(items);
  }
  const queues = Array.from(
    { length: settlementLanes * 2 },
    () => new MicroBatchQueue(dispatch, maxBatchSize, batchWindowMs, 1, "adaptive"),
  );
  return {
    forAccount(id: string) {
      const hit = recent.get(id);
      const now = performance.now();
      const busy = hit && hit.requests.size === BUSY_COUNT && now - hit.last <= RECENT_MS;
      if (busy) {
        hit.last = now;
        recent.delete(id);
        recent.set(id, hit);
      }
      return queues[walletLane(id, settlementLanes) + (busy ? settlementLanes : 0)]!;
    },
    async drain() {
      await Promise.all(queues.map((queue) => queue.drain()));
    },
  };
}
