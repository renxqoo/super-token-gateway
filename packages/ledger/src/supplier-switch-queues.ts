import {
  activeSupplierAttemptIndex,
  checkSupplierRebindFunding,
  inactiveSupplierAttempt,
  inactiveSwitchFunding,
  nextSupplierHold,
  type SupplierRebindFunding,
} from "./supplier-switch.ts";
import type { SwitchSupplierInput, SwitchSupplierResult } from "./types.ts";
import { readSupplierFundingRevision } from "./supplier-funds.ts";
import { MicroBatchQueue } from "./micro-batch.ts";
import {
  cellKey,
  type SupplierCellRow,
  toCellRow,
  preferredCell,
  withPgConcurrencyRetry,
} from "./funds.ts";
import {
  backedSupplierCells,
  decodeSupplierHolds,
  readBackedSupplierLeaseIds,
  readSupplierAttemptFunding,
  readSupplierLeaseClaim,
  readSupplierReserves,
  type StoredSupplierHoldEntry,
  type SupplierLeaseReservation,
} from "./supplier-reservations.ts";
import type { SQL } from "bun";
import type { HoldTransitionLeaseHooks } from "./hold-transitions.ts";
import {
  writeInferenceAttempts,
  type InferenceAttemptWrite,
} from "./inference-attempt-diagnostics.ts";

export function createSupplierSwitchQueues({
  db,
  leases,
  executeSingleSwitch,
  maxBatchSize,
  batchWindowMs,
}: {
  db: SQL;
  leases: HoldTransitionLeaseHooks;
  executeSingleSwitch: (
    input: SwitchSupplierInput,
    nextSup: bigint,
    reqCust: bigint | null,
  ) => Promise<SwitchSupplierResult>;
  maxBatchSize: number;
  batchWindowMs: number;
}) {
  type FastSwitchJob = { input: SwitchSupplierInput; nextSup: bigint };
  type SwitchOutcome = SwitchSupplierResult | Promise<SwitchSupplierResult>;
  const batchSwitches =
    (
      run: (
        uniqueJobs: { index: number; job: FastSwitchJob }[],
        out: SwitchOutcome[],
        fallbackIndexes: number[],
      ) => Promise<void>,
    ) =>
    async (jobs: FastSwitchJob[]) => {
      const seenReq = new Set<string>();
      const uniqueJobs: { index: number; job: FastSwitchJob }[] = [];
      const repeatedIndexes: number[] = [];
      for (let i = 0; i < jobs.length; i++) {
        const job = jobs[i]!;
        if (seenReq.has(job.input.request_id)) {
          repeatedIndexes.push(i);
          continue;
        }
        seenReq.add(job.input.request_id);
        uniqueJobs.push({ index: i, job });
      }
      const { out, fallbackIndexes } = await withPgConcurrencyRetry(async () => {
        const attempt = {
          out: Array.from<SwitchOutcome>({ length: jobs.length }),
          fallbackIndexes: [...repeatedIndexes],
        };
        await run(uniqueJobs, attempt.out, attempt.fallbackIndexes);
        return attempt;
      }, 2);
      for (const idx of fallbackIndexes) {
        const job = jobs[idx]!;
        out[idx] = executeSingleSwitch(job.input, job.nextSup, null);
      }
      return out;
    };
  const fastSwitchQueue = new MicroBatchQueue<FastSwitchJob, SwitchSupplierResult>(
    batchSwitches(async (uniqueJobs, out, fallbackIndexes) => {
      const reqIds = uniqueJobs.map((u) => u.job.input.request_id).sort();
      const rebound: { requestId: string; nextAttemptId: string; nextChannelId: string }[] = [];

      await db.begin(async (tx) => {
        const holdRows = await tx<
          {
            request_id: string;
            held_atoms: string;
            supplier_holds: string;
            supplier_lease_id: string | null;
            state: string;
          }[]
        >`
          SELECT request_id, held_atoms::text, supplier_holds::text, supplier_lease_id, state
          FROM public.billing_holds WHERE request_id = ANY(${reqIds}::uuid[])
          ORDER BY request_id FOR NO KEY UPDATE
        `;
        const holdByReq = new Map(holdRows.map((h) => [h.request_id, h]));
        const candidates: (SupplierRebindFunding & {
          index: number;
          job: FastSwitchJob;
          failedIdx: number;
          heldAtoms: string;
          attempts: StoredSupplierHoldEntry[];
        })[] = [];
        for (const { index, job } of uniqueJobs) {
          const { input, nextSup } = job;
          const hold = holdByReq.get(input.request_id);
          if (!hold || hold.state !== "HELD") {
            out[index] = {
              ok: false,
              code: "hold_not_active",
              message: "Billing hold is no longer active",
            };
            continue;
          }
          const supplierHolds = decodeSupplierHolds(hold.supplier_holds);
          const failedIdx = activeSupplierAttemptIndex(supplierHolds, input);
          if (failedIdx < 0) {
            out[index] = inactiveSupplierAttempt();
            continue;
          }
          const oldSh = supplierHolds[failedIdx]!;
          const source = readSupplierAttemptFunding(oldSh);
          if (!source) {
            out[index] = inactiveSwitchFunding();
            continue;
          }
          if (
            source.account_id !== input.next_account_id ||
            source.currency !== input.next_currency ||
            source.atoms !== nextSup
          ) {
            fallbackIndexes.push(index);
            continue;
          }
          candidates.push({
            index,
            job,
            failedIdx,
            heldAtoms: hold.held_atoms,
            requestId: input.request_id,
            supplierLeaseId: hold.supplier_lease_id,
            attempts: supplierHolds,
            source,
          });
        }
        const rejected = await checkSupplierRebindFunding(tx, candidates);
        const updates: {
          request_id: string;
          supplier_holds: string;
          expires_at: string | null;
        }[] = [];
        const diagnostics: InferenceAttemptWrite[] = [];
        for (const {
          index,
          job: { input, nextSup },
          failedIdx,
          heldAtoms,
          requestId,
          attempts,
          source,
        } of candidates) {
          const failure = rejected.get(requestId);
          if (failure) {
            out[index] = failure;
            continue;
          }
          attempts[failedIdx] = { ...attempts[failedIdx]!, state: "RELEASED" };
          attempts.push(nextSupplierHold(input, nextSup, source.cell));
          updates.push({
            request_id: input.request_id,
            supplier_holds: JSON.stringify(attempts),
            expires_at: input.expires_at ?? null,
          });
          if (input.failed_diagnostics) diagnostics.push(input.failed_diagnostics);
          rebound.push({
            requestId: input.request_id,
            nextAttemptId: input.next_attempt_id,
            nextChannelId: input.next_channel_id,
          });
          out[index] = {
            ok: true,
            next_cell: source.cell,
            held_atoms: heldAtoms,
          };
        }
        if (updates.length > 0) {
          await tx`
            UPDATE public.billing_holds AS h
            SET supplier_holds = u.supplier_holds::jsonb,
                expires_at = GREATEST(h.expires_at, COALESCE(u.expires_at, h.expires_at))
            FROM unnest(
              ${updates.map((u) => u.request_id)}::uuid[],
              ${updates.map((u) => u.supplier_holds)}::text[],
              ${updates.map((u) => u.expires_at)}::timestamptz[]
            ) AS u(request_id, supplier_holds, expires_at)
            WHERE h.request_id = u.request_id
          `;
        }
        await writeInferenceAttempts(tx, diagnostics);
      });
      for (const r of rebound) {
        leases.rebindHoldAttempt(r.requestId, r.nextAttemptId, r.nextChannelId);
      }
    }),
    Math.max(maxBatchSize, 256),
    batchWindowMs,
    4,
  );

  const unknownSwitchQueue = new MicroBatchQueue<FastSwitchJob, SwitchSupplierResult>(
    batchSwitches(async (uniqueJobs, out) => {
      const reqIds = uniqueJobs.map((u) => u.job.input.request_id).sort();
      const acctIds = [...new Set(uniqueJobs.map((u) => u.job.input.next_account_id))].sort();
      const detachedSuppliers: { requestId: string; slId: string | null; supAtoms: bigint }[] = [];

      await db.begin(async (tx) => {
        const holdRows = await tx`
          SELECT request_id, held_atoms::text, supplier_holds::text, supplier_lease_id, state
          FROM public.billing_holds
          WHERE request_id = ANY(${reqIds}::uuid[])
          ORDER BY request_id
          FOR NO KEY UPDATE
        `;
        const holdByReq = new Map<
          string,
          {
            request_id: string;
            held_atoms: string;
            supplier_holds: StoredSupplierHoldEntry[];
            supplier_lease_id: string | null;
            state: string;
          }
        >();
        const slIdSet = new Set<string>();
        for (const r of holdRows) {
          const slId = r.supplier_lease_id ? String(r.supplier_lease_id) : null;
          if (r.state === "HELD" && slId) slIdSet.add(slId);
          holdByReq.set(String(r.request_id), {
            request_id: String(r.request_id),
            held_atoms: String(r.held_atoms),
            supplier_holds: decodeSupplierHolds(r.supplier_holds),
            supplier_lease_id: slId,
            state: String(r.state),
          });
        }

        const slIds = [...slIdSet].sort();
        const slById = new Map<string, SupplierLeaseReservation & { id: string; dirty: boolean }>();
        if (slIds.length > 0) {
          const slRows = await tx`
            SELECT id, account_id, currency, cell, remaining_atoms::text, spent_atoms::text, state
            FROM public.supplier_leases
            WHERE id = ANY(${slIds}::uuid[])
            ORDER BY id
            FOR UPDATE
          `;
          for (const r of slRows) {
            slById.set(String(r.id), {
              id: String(r.id),
              account_id: String(r.account_id),
              currency: String(r.currency),
              cell: Number(r.cell),
              remaining: BigInt(String(r.remaining_atoms)),
              spent: BigInt(String(r.spent_atoms)),
              state: String(r.state),
              dirty: false,
            });
          }
        }
        const backedLeases = await readBackedSupplierLeaseIds(tx, slById);

        const acctRows = await tx`
          SELECT id, state FROM public.upstream_accounts
          WHERE id = ANY(${acctIds}::uuid[])
          ORDER BY id
          FOR SHARE
        `;
        const activeAccounts = new Set<string>();
        for (const r of acctRows) {
          if (r.state === "ACTIVE") activeAccounts.add(String(r.id));
        }

        const directSources = new Map<
          string,
          NonNullable<ReturnType<typeof readSupplierAttemptFunding>>
        >();
        for (const {
          job: { input },
        } of uniqueJobs) {
          const hold = holdByReq.get(input.request_id);
          if (hold?.state !== "HELD" || hold.supplier_lease_id) continue;
          const source = readSupplierAttemptFunding(
            hold.supplier_holds[activeSupplierAttemptIndex(hold.supplier_holds, input)],
          );
          if (source) directSources.set(input.request_id, source);
        }
        const fundingScopes = [
          ...slById.values().filter(({ state }) => state === "ACTIVE"),
          ...directSources.values(),
        ];
        const cellRowsRaw = await tx<Record<string, unknown>[]>`
          SELECT c.account_id, c.currency, c.cell, c.balance_atoms::text, c.reserved_atoms::text, c.spent_atoms::text, c.revision::text
          FROM public.supplier_cells c
          WHERE c.account_id = ANY(${acctIds}::uuid[]) ${
            fundingScopes.length > 0
              ? tx`OR (c.account_id, c.currency, c.cell) IN (
            SELECT * FROM unnest(${fundingScopes.map((scope) => scope.account_id)}::uuid[],
              ${fundingScopes.map((scope) => scope.currency)}::text[], ${fundingScopes.map((scope) => scope.cell)}::smallint[])
          )`
              : tx``
          }
          ORDER BY c.account_id, c.currency, c.cell
          FOR NO KEY UPDATE
        `;
        const cellsByAcctCur = new Map<string, SupplierCellRow[]>();
        const allCells = cellRowsRaw.map(toCellRow);
        const backedCells = backedSupplierCells(
          allCells,
          await readSupplierReserves(tx, fundingScopes),
        );
        for (const c of allCells) {
          const k = `${c.account_id}:${c.currency}`;
          const list = cellsByAcctCur.get(k);
          if (list) list.push(c);
          else cellsByAcctCur.set(k, [c]);
        }

        const holdUpdates: {
          request_id: string;
          supplier_holds: string;
          clear_sl: boolean;
          expires_at: string | null;
        }[] = [];
        const diagnostics: InferenceAttemptWrite[] = [];
        for (const { index, job } of uniqueJobs) {
          const { input, nextSup } = job;
          const hold = holdByReq.get(input.request_id);
          if (!hold || hold.state !== "HELD") {
            out[index] = {
              ok: false,
              code: "hold_not_active",
              message: "Billing hold is no longer active",
            };
            continue;
          }
          if (!activeAccounts.has(input.next_account_id)) {
            out[index] = {
              ok: false,
              code: "supplier_unavailable",
              message: "Fallback supplier account is not active",
            };
            continue;
          }
          const supplierHolds = [...hold.supplier_holds];
          const failedIdx = activeSupplierAttemptIndex(supplierHolds, input);
          if (failedIdx < 0) {
            out[index] = inactiveSupplierAttempt();
            continue;
          }
          if (!hold.supplier_lease_id) {
            const source = directSources.get(input.request_id);
            if (!source) {
              out[index] = inactiveSwitchFunding();
              continue;
            }
            const key = cellKey(source.account_id, source.currency, source.cell);
            if (!backedCells.has(key)) {
              out[index] = inactiveSwitchFunding();
              continue;
            }
          }
          const acctCells =
            cellsByAcctCur.get(`${input.next_account_id}:${input.next_currency}`) ?? [];
          const start = preferredCell(input.next_attempt_id);
          let chosen: SupplierCellRow | undefined;
          for (let offset = 0; offset < acctCells.length; offset++) {
            const cand = acctCells[(start + offset) % acctCells.length]!;
            if (cand.balance_atoms - cand.reserved_atoms >= nextSup) {
              chosen = cand;
              break;
            }
          }
          if (!chosen) {
            out[index] = {
              ok: false,
              code: "supplier_insufficient_balance",
              message: "Fallback supplier lacks sufficient balance",
              funding: {
                revision: await readSupplierFundingRevision(
                  tx,
                  input.next_account_id,
                  input.next_currency,
                ),
                rejected_atoms: nextSup.toString(),
              },
            };
            continue;
          }

          let clearSl = false;
          if (hold.supplier_lease_id) {
            const sl = slById.get(hold.supplier_lease_id);
            const supAtoms = readSupplierLeaseClaim(sl, supplierHolds, hold.state);
            if (!sl || !backedLeases.has(sl.id) || supAtoms === null) {
              out[index] = inactiveSwitchFunding();
              continue;
            }
            const key = cellKey(sl.account_id, sl.currency, sl.cell);
            if (!backedCells.has(key)) {
              out[index] = inactiveSwitchFunding();
              continue;
            }
            sl.remaining -= supAtoms;
            sl.dirty = true;
            clearSl = true;
            detachedSuppliers.push({ requestId: input.request_id, slId: sl.id, supAtoms });
          } else {
            detachedSuppliers.push({
              requestId: input.request_id,
              slId: null,
              supAtoms: 0n,
            });
          }

          supplierHolds[failedIdx] = {
            ...supplierHolds[failedIdx]!,
            ...(input.failed_provider_request_id
              ? { provider_request_id: input.failed_provider_request_id }
              : {}),
            state: "UNKNOWN",
          };
          chosen.reserved_atoms += nextSup;
          chosen.revision += 1n;
          chosen.dirty = true;
          supplierHolds.push(nextSupplierHold(input, nextSup, chosen.cell));
          holdUpdates.push({
            request_id: input.request_id,
            supplier_holds: JSON.stringify(supplierHolds),
            clear_sl: clearSl,
            expires_at: input.expires_at ?? null,
          });
          if (input.failed_diagnostics) diagnostics.push(input.failed_diagnostics);
          out[index] = {
            ok: true,
            next_cell: chosen.cell,
            held_atoms: hold.held_atoms,
          };
        }

        const dirtySl = [...slById.values()].filter((s) => s.dirty);
        const dirtyCells = allCells.filter((c) => c.dirty);
        if (dirtySl.length > 0 || dirtyCells.length > 0 || holdUpdates.length > 0) {
          await tx`
            WITH
              upd_sl AS (
                UPDATE public.supplier_leases AS l SET
                  remaining_atoms = u.remaining_atoms,
                  updated_at = now()
                FROM unnest(
                  ${dirtySl.map((s) => s.id)}::uuid[],
                  ${dirtySl.map((s) => s.remaining.toString())}::numeric[]
                ) AS u(id, remaining_atoms)
                WHERE l.id = u.id
              ),
              upd_c AS (
                UPDATE public.supplier_cells AS c SET
                  reserved_atoms = u.reserved_atoms,
                  revision = u.revision
                FROM unnest(
                  ${dirtyCells.map((c) => c.account_id)}::uuid[],
                  ${dirtyCells.map((c) => c.currency)}::text[],
                  ${dirtyCells.map((c) => c.cell)}::smallint[],
                  ${dirtyCells.map((c) => c.reserved_atoms.toString())}::numeric[],
                  ${dirtyCells.map((c) => c.revision.toString())}::numeric[]
                ) AS u(account_id, currency, cell, reserved_atoms, revision)
                WHERE c.account_id = u.account_id AND c.currency = u.currency AND c.cell = u.cell
              ),
              upd_h AS (
                UPDATE public.billing_holds AS h SET
                  supplier_holds = u.supplier_holds::jsonb,
                  supplier_lease_id = CASE WHEN u.clear_sl THEN NULL ELSE h.supplier_lease_id END,
                  expires_at = GREATEST(h.expires_at, COALESCE(u.expires_at, h.expires_at))
                FROM unnest(
                  ${holdUpdates.map((h) => h.request_id)}::uuid[],
                  ${holdUpdates.map((h) => h.supplier_holds)}::text[],
                  ${holdUpdates.map((h) => h.clear_sl)}::boolean[],
                  ${holdUpdates.map((h) => h.expires_at)}::timestamptz[]
                ) AS u(request_id, supplier_holds, clear_sl, expires_at)
                WHERE h.request_id = u.request_id
              )
            SELECT 1
          `;
        }
        await writeInferenceAttempts(tx, diagnostics);
      });
      for (const d of detachedSuppliers) {
        leases.notifySupplierDetachedLocal(d.requestId, d.slId, d.supAtoms);
      }
    }),
    Math.max(maxBatchSize, 256),
    batchWindowMs,
    1,
  );

  return { fastSwitchQueue, unknownSwitchQueue };
}
