import { coverSupplierCells, lockSupplierFunding } from "./supplier-coverage.ts";
import {
  lockSupplierOverrunAdjustment,
  supplierOverrunAdjustmentTotal,
} from "./supplier-overrun.ts";
import type { SQL } from "bun";
import { DomainError, SERVICE_POINTS } from "@gateway/kernel";
import type {
  AdjustSupplierBalanceInput,
  AdjustSupplierBalanceResult,
  RechargeSupplierInput,
  SupplierFundingHint,
} from "./types.ts";
import {
  CELL_COUNT,
  parseAtoms,
  parseSignedAtoms,
  sha256Hex,
  insertJournalLines,
  isolateSupplierAccounts,
  flushDirtyCells,
  type SupplierCellRow,
  type SupplierFundingScope,
} from "./funds.ts";

type SupplierBalance = {
  balance_atoms: string;
  reserved_atoms: string;
  spent_atoms: string;
};

type SupplierAccountBalances = {
  account_id: string;
  state: AdjustSupplierBalanceResult["account_state"];
  balances: (SupplierBalance & { currency: string })[];
};

async function readSupplierBalances(db: SQL, accountIds: string[], currency?: string) {
  if (accountIds.length === 0) return [];

  const scope =
    currency === undefined
      ? db`account_id = ANY(${accountIds}::uuid[])`
      : db`account_id = ANY(${accountIds}::uuid[]) AND currency = ${currency}`;
  const rows = await db<
    (SupplierBalance & {
      account_id: string;
      state: SupplierAccountBalances["state"];
      currency: string | null;
    })[]
  >`
    WITH entries AS (
      SELECT account_id, currency, balance_atoms, 0::numeric AS reserved_atoms, spent_atoms
      FROM public.supplier_root_balances WHERE ${scope}
      UNION ALL
      SELECT account_id, currency, balance_atoms, reserved_atoms, spent_atoms
      FROM public.supplier_cells WHERE ${scope}
      UNION ALL
      SELECT account_id, currency, -spent_atoms, -spent_atoms, spent_atoms
      FROM public.supplier_leases WHERE ${scope} AND state = 'ACTIVE'
    ),
    totals AS (
      SELECT account_id, currency, sum(balance_atoms) AS balance_atoms,
        sum(reserved_atoms) AS reserved_atoms, sum(spent_atoms) AS spent_atoms
      FROM entries
      GROUP BY account_id, currency
    )
    SELECT a.id::text AS account_id, a.state, t.currency,
      coalesce(t.balance_atoms, 0)::text AS balance_atoms,
      coalesce(t.reserved_atoms, 0)::text AS reserved_atoms,
      coalesce(t.spent_atoms, 0)::text AS spent_atoms
    FROM public.upstream_accounts a
    LEFT JOIN totals t ON t.account_id = a.id
    WHERE a.id = ANY(${accountIds}::uuid[])
    ORDER BY a.id, t.currency
  `;
  const accounts = new Map<string, SupplierAccountBalances>();
  for (const { account_id, state, currency, ...amounts } of rows) {
    let account = accounts.get(account_id);
    if (!account) {
      account = { account_id, state, balances: [] };
      accounts.set(account_id, account);
    }
    if (currency !== null) account.balances.push({ currency, ...amounts });
  }
  return [...accounts.values()];
}

async function lockFundingAccount(tx: SQL, accountId: string) {
  const [account] = await tx<{ state: AdjustSupplierBalanceResult["account_state"] }[]>`
    SELECT state FROM public.upstream_accounts WHERE id = ${accountId}::uuid FOR NO KEY UPDATE
  `;
  if (!account) throw new DomainError("not_found", "Upstream account not found");
  return account;
}

async function openSupplierFunding(tx: SQL, scope: SupplierFundingScope) {
  await tx`
    INSERT INTO public.supplier_root_balances (account_id, currency, balance_atoms)
    VALUES (${scope.account_id}::uuid, ${scope.currency}, 0)
    ON CONFLICT (account_id, currency) DO NOTHING
  `;
  await tx`
    INSERT INTO public.supplier_cells (account_id, currency, cell, balance_atoms)
    SELECT ${scope.account_id}::uuid, ${scope.currency}, g::smallint, 0
    FROM generate_series(0, ${CELL_COUNT - 1}) AS g
    ON CONFLICT (account_id, currency, cell) DO NOTHING
  `;
  return lockSupplierFunding(tx, [scope]);
}

function distributeRoot(cells: SupplierCellRow[], root: bigint) {
  if (root <= 0n) return root;
  const count = BigInt(cells.length);
  const perCell = root / count;
  const remainder = root % count;
  for (const [i, cell] of cells.entries()) {
    const share = perCell + (BigInt(i) < remainder ? 1n : 0n);
    if (share === 0n) continue;
    cell.balance_atoms += share;
    cell.revision += 1n;
    cell.dirty = true;
  }
  return 0n;
}

function creditFunding(cells: SupplierCellRow[], root: bigint, credit: bigint) {
  return distributeRoot(cells, coverSupplierCells(cells, root + credit).rootBalance);
}

function requireSupplierCurrency(currency: string) {
  if (currency === SERVICE_POINTS) {
    throw new DomainError("invalid_billing_unit", "Supplier funds require a currency");
  }
}

export async function readSupplierFundingRevision(
  db: SQL,
  accountId: string,
  currency: string,
): Promise<string> {
  const [root] = await db<{ revision: string }[]>`
    SELECT revision::text FROM public.supplier_root_balances
    WHERE account_id = ${accountId}::uuid AND currency = ${currency}
  `;
  return root?.revision ?? "0";
}

export async function validateSupplierFundingHint(
  tx: SQL,
  accountId: string,
  currency: string,
  atoms: bigint,
  hint: SupplierFundingHint,
) {
  if (hint.expires_at_epoch_ms <= Date.now() || atoms < BigInt(hint.rejected_atoms)) {
    return undefined;
  }
  const [status] = await tx<{ revision: string; funded: boolean }[]>`
    SELECT coalesce((
      SELECT revision FROM public.supplier_root_balances
      WHERE account_id = ${accountId}::uuid AND currency = ${currency}
    ), 0)::text AS revision,
    EXISTS (
      SELECT FROM public.supplier_cells
      WHERE account_id = ${accountId}::uuid AND currency = ${currency}
        AND balance_atoms - reserved_atoms >= ${atoms.toString()}::numeric
    ) AS funded
  `;
  return status!;
}

export function createSupplierFunds(db: SQL) {
  return {
    async rechargeSupplier(input: RechargeSupplierInput): Promise<{
      operation_id: string;
      replayed: boolean;
      total_balance_atoms: string;
      funding_revision?: string;
    }> {
      requireSupplierCurrency(input.currency);
      const atoms = parseAtoms(input.amount_atoms);
      if (atoms === null || atoms <= 0n) throw new Error("Recharge amount must be positive");
      const fingerprint = sha256Hex({
        account_id: input.account_id.toLowerCase(),
        currency: input.currency,
        amount_atoms: input.amount_atoms,
        reason: input.reason ?? "",
      });
      return db.begin(async (tx) => {
        await lockFundingAccount(tx, input.account_id);
        const existingOp = await tx`
          SELECT id, receipt, currency = ${input.currency} AND amount_atoms = ${atoms.toString()}::numeric
            AND reason = ${input.reason ?? ""} AS matches FROM public.funding_operations
          WHERE side = 'SUPPLIER' AND entity_id = ${input.account_id} AND kind = 'SUPPLIER_RECHARGE' AND external_ref = ${input.external_ref}
        `;
        if (existingOp.length > 0) {
          if (!existingOp[0]!.matches) {
            throw new DomainError("adjustment_conflict", "Supplier recharge external_ref conflict");
          }
          const rec = existingOp[0]!.receipt as {
            total_balance_atoms: string;
            funding_revision?: string;
          };
          return {
            operation_id: String(existingOp[0]!.id),
            replayed: true,
            total_balance_atoms: rec.total_balance_atoms,
            ...(rec.funding_revision !== undefined && { funding_revision: rec.funding_revision }),
          };
        }

        const { roots, cells } = await openSupplierFunding(tx, input);
        const rootBal = creditFunding(cells, BigInt(roots[0]!.balance_atoms), atoms);
        await flushDirtyCells(tx, cells);
        const [root] = await tx<{ revision: string }[]>`
          UPDATE public.supplier_root_balances
          SET balance_atoms = ${rootBal.toString()}::numeric, revision = revision + 1
          WHERE account_id = ${input.account_id} AND currency = ${input.currency}
          RETURNING revision::text
        `;
        const [leaseSpend] = await tx<{ spent: string }[]>`
          SELECT coalesce(sum(spent_atoms), 0)::text AS spent
          FROM public.supplier_leases
          WHERE account_id = ${input.account_id}::uuid
            AND currency = ${input.currency}
            AND state = 'ACTIVE'
        `;
        const deferredSpent = BigInt(leaseSpend?.spent ?? "0");
        const total = cells.reduce((acc, c) => acc + c.balance_atoms, rootBal) - deferredSpent;
        const opId = crypto.randomUUID();
        await insertJournalLines(tx, [
          {
            journal_id: opId,
            ordinal: 0,
            side: "SUPPLIER",
            entity_id: input.account_id,
            request_id: null,
            reference: `supplier_recharge:${input.external_ref}`,
            kind: "SUPPLIER_RECHARGE",
            currency: input.currency,
            account: "upstream:available",
            atoms,
          },
          {
            journal_id: opId,
            ordinal: 1,
            side: "SUPPLIER",
            entity_id: input.account_id,
            request_id: null,
            reference: `supplier_recharge:${input.external_ref}`,
            kind: "SUPPLIER_RECHARGE",
            currency: input.currency,
            account: "upstream:funding",
            atoms: -atoms,
          },
        ]);
        const receipt = { total_balance_atoms: total.toString(), funding_revision: root!.revision };
        await tx`
          INSERT INTO public.funding_operations (id, side, entity_id, kind, external_ref, fingerprint, amount_atoms, currency, reason, receipt)
          VALUES (${opId}, 'SUPPLIER', ${input.account_id}, 'SUPPLIER_RECHARGE', ${input.external_ref}, ${fingerprint}, ${atoms.toString()}::numeric, ${input.currency}, ${input.reason ?? ""}, ${receipt}::jsonb)
        `;
        return { operation_id: opId, replayed: false, ...receipt };
      });
    },

    async adjustSupplierBalance(
      input: AdjustSupplierBalanceInput,
    ): Promise<AdjustSupplierBalanceResult> {
      requireSupplierCurrency(input.currency);
      const delta = parseSignedAtoms(input.delta_atoms);
      if (delta === null || delta === 0n) {
        throw new DomainError(
          "validation_error",
          "Supplier adjustment delta_atoms must be non-zero",
        );
      }
      const allowNegative = Boolean(input.allow_negative);
      const fingerprint = sha256Hex({
        account_id: input.account_id.toLowerCase(),
        currency: input.currency,
        delta_atoms: input.delta_atoms,
        allow_negative: allowNegative,
        reason: input.reason,
      });

      return db.begin(async (tx) => {
        const overrun = await lockSupplierOverrunAdjustment(tx, input);
        const acct = await lockFundingAccount(tx, input.account_id);
        const existingOp = await tx`
          SELECT id, receipt, currency = ${input.currency} AND amount_atoms = ${delta.toString()}::numeric
            AND reason = ${input.reason} AND (payload->>'allow_negative')::boolean = ${allowNegative} AS matches
          FROM public.funding_operations
          WHERE side = 'SUPPLIER' AND entity_id = ${input.account_id}::uuid
            AND kind = 'SUPPLIER_ADJUST' AND external_ref = ${input.external_ref}
        `;
        if (existingOp.length > 0) {
          if (!existingOp[0]!.matches) {
            throw new DomainError(
              "adjustment_conflict",
              "Supplier adjustment external_ref conflict",
            );
          }
          const rec = existingOp[0]!.receipt as {
            delta_atoms: string;
            total_balance_atoms: string;
            reserved_atoms: string;
            account_state: "ACTIVE" | "DISABLED" | "RECONCILE_REQUIRED";
          };
          return {
            operation_id: String(existingOp[0]!.id),
            replayed: true,
            delta_atoms: rec.delta_atoms,
            total_balance_atoms: rec.total_balance_atoms,
            reserved_atoms: rec.reserved_atoms,
            account_state: rec.account_state,
          };
        }
        if (overrun) {
          if (overrun.state === "REVIEWED") {
            throw new DomainError(
              "adjustment_conflict",
              "Supplier overrun has already been reviewed",
            );
          }
          const adjusted = await supplierOverrunAdjustmentTotal(
            tx,
            input.account_id,
            input.currency,
            overrun.reference,
          );
          if (adjusted + delta > BigInt(overrun.supplier_cost_atoms)) {
            throw new DomainError(
              "adjustment_conflict",
              "Supplier adjustment would reduce the net cost below zero",
            );
          }
        }

        const { roots, cells } = await openSupplierFunding(tx, input);
        let rootBal = BigInt(roots[0]!.balance_atoms);
        let accountState = acct.state;
        let bumpedEpoch: number | undefined;

        if (delta > 0n) {
          rootBal = creditFunding(cells, rootBal, delta);
        } else {
          const amount = -delta;
          const totalFree = cells.reduce(
            (total, cell) => total + cell.balance_atoms - cell.reserved_atoms,
            rootBal,
          );
          if (!allowNegative && amount > totalFree) {
            throw new DomainError(
              "supplier_insufficient_balance",
              "Supplier account has insufficient available balance for negative adjustment",
            );
          }
          let rem = amount;
          if (rootBal > 0n && rem > 0n) {
            const takeRoot = rem < rootBal ? rem : rootBal;
            rootBal -= takeRoot;
            rem -= takeRoot;
          }
          if (rem > 0n) {
            const ordered = [...cells].sort((a, b) => {
              const fa = a.balance_atoms - a.reserved_atoms;
              const fb = b.balance_atoms - b.reserved_atoms;
              return fb > fa ? 1 : fb < fa ? -1 : a.cell - b.cell;
            });
            for (const c of ordered) {
              if (rem === 0n) break;
              const free = c.balance_atoms - c.reserved_atoms;
              if (free <= 0n) continue;
              const take = rem < free ? rem : free;
              c.balance_atoms -= take;
              c.revision += 1n;
              c.dirty = true;
              rem -= take;
            }
          }
          if (rem > 0n) {
            cells[0]!.balance_atoms -= rem;
            cells[0]!.revision += 1n;
            cells[0]!.dirty = true;
          }
        }

        await flushDirtyCells(tx, cells);
        await tx`
          UPDATE public.supplier_root_balances
          SET balance_atoms = ${rootBal.toString()}::numeric, revision = revision + 1
          WHERE account_id = ${input.account_id}::uuid AND currency = ${input.currency}
        `;

        const leaseSpendRows = await tx<{ cell: number; spent: string }[]>`
          SELECT cell, coalesce(sum(spent_atoms), 0)::text AS spent
          FROM public.supplier_leases
          WHERE account_id = ${input.account_id}::uuid
            AND currency = ${input.currency}
            AND state = 'ACTIVE'
            AND spent_atoms > 0
          GROUP BY cell
        `;
        const deferredByCell = new Map<number, bigint>();
        let totalDeferredSpent = 0n;
        for (const r of leaseSpendRows) {
          const spent = BigInt(r.spent);
          deferredByCell.set(Number(r.cell), spent);
          totalDeferredSpent += spent;
        }
        const totalBalance =
          rootBal + cells.reduce((acc, c) => acc + c.balance_atoms, 0n) - totalDeferredSpent;
        const totalReserved =
          cells.reduce((acc, c) => acc + c.reserved_atoms, 0n) - totalDeferredSpent;
        const breached =
          totalBalance < 0n ||
          cells.some((c) => {
            const deferred = deferredByCell.get(c.cell) ?? 0n;
            const liveBalance = c.balance_atoms - deferred;
            const liveReserved = c.reserved_atoms - deferred;
            return liveBalance < 0n || liveBalance < liveReserved;
          });

        if (breached && accountState === "ACTIVE") {
          bumpedEpoch = await isolateSupplierAccounts(tx, [input]);
          if (bumpedEpoch !== undefined) accountState = "RECONCILE_REQUIRED";
        }

        const opId = crypto.randomUUID();
        await insertJournalLines(tx, [
          {
            journal_id: opId,
            ordinal: 0,
            side: "SUPPLIER",
            entity_id: input.account_id,
            request_id: null,
            reference: `supplier_adjust:${input.external_ref}`,
            kind: "SUPPLIER_ADJUST",
            currency: input.currency,
            account: "upstream:available",
            atoms: delta,
          },
          {
            journal_id: opId,
            ordinal: 1,
            side: "SUPPLIER",
            entity_id: input.account_id,
            request_id: null,
            reference: `supplier_adjust:${input.external_ref}`,
            kind: "SUPPLIER_ADJUST",
            currency: input.currency,
            account: "upstream:adjustment",
            atoms: -delta,
          },
        ]);

        const payload = {
          actor: input.actor ?? null,
          allow_negative: allowNegative,
        };
        const receipt = {
          delta_atoms: delta.toString(),
          total_balance_atoms: totalBalance.toString(),
          reserved_atoms: totalReserved.toString(),
          account_state: accountState,
        };
        await tx`
          INSERT INTO public.funding_operations (
            id, side, entity_id, kind, external_ref, fingerprint,
            amount_atoms, currency, reason, payload, receipt
          )
          VALUES (
            ${opId}::uuid, 'SUPPLIER', ${input.account_id}::uuid, 'SUPPLIER_ADJUST',
            ${input.external_ref}, ${fingerprint}, ${delta.toString()}::numeric,
            ${input.currency}, ${input.reason}, ${payload}::jsonb, ${receipt}::jsonb
          )
        `;

        return {
          operation_id: opId,
          replayed: false,
          delta_atoms: delta.toString(),
          total_balance_atoms: totalBalance.toString(),
          reserved_atoms: totalReserved.toString(),
          account_state: accountState,
          ...(bumpedEpoch !== undefined ? { config_epoch: bumpedEpoch } : {}),
        };
      });
    },

    async rebalanceSupplierCells(accountId: string, currency: string): Promise<boolean> {
      return db.begin(async (tx) => {
        const { roots, cells } = await lockSupplierFunding(tx, [
          { account_id: accountId, currency },
        ]);
        if (!roots.length || !cells.length) return false;
        const funding = coverSupplierCells(cells, BigInt(roots[0]!.balance_atoms));
        if (!funding.covered) return false;
        let freePool = funding.rootBalance;
        for (const c of cells) {
          const free = c.balance_atoms - c.reserved_atoms;
          if (free > 0n) {
            c.balance_atoms -= free;
            c.revision += 1n;
            freePool += free;
            c.dirty = true;
          }
        }
        if (freePool === 0n && !cells.some((cell) => cell.dirty)) return false;
        distributeRoot(cells, freePool);
        await flushDirtyCells(tx, cells);
        await tx`
          UPDATE public.supplier_root_balances
          SET balance_atoms = 0, revision = revision + 1
          WHERE account_id = ${accountId} AND currency = ${currency}
        `;
        return true;
      });
    },

    async getSupplierBalance(accountId: string, currency: string): Promise<SupplierBalance> {
      const [account] = await readSupplierBalances(db, [accountId], currency);
      const balance = account?.balances[0];
      if (!balance) return { balance_atoms: "0", reserved_atoms: "0", spent_atoms: "0" };
      const { balance_atoms, reserved_atoms, spent_atoms } = balance;
      return { balance_atoms, reserved_atoms, spent_atoms };
    },

    listSupplierBalances(accountIds: string[]) {
      return readSupplierBalances(db, accountIds);
    },
  };
}
