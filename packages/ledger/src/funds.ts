import type { SQL } from "bun";
import { canonical, DomainError, SERVICE_POINTS } from "@gateway/kernel";
import type { HoldLotAllocation, WalletPolicy, WalletSnapshot } from "./types.ts";

export const MAX_ATOMS = 10n ** 38n - 1n;
export const CELL_COUNT = 16;

export const fastUuid = Bun.randomUUIDv7;

export function timestampMs(value: unknown): number {
  return value instanceof Date ? value.getTime() : Date.parse(String(value));
}

export function pgTextArray(items: readonly (string | null)[]): string {
  let encoded = "{";
  for (let i = 0; i < items.length; i++) {
    if (i !== 0) encoded += ",";
    const value = items[i]!;
    if (value === null) {
      encoded += "NULL";
    } else if (!value.includes('"') && !value.includes("\\")) {
      encoded += '"' + value + '"';
    } else {
      encoded += '"' + value.replace(/[\\"]/g, "\\$&") + '"';
    }
  }
  return encoded + "}";
}

export type WalletRow = {
  id: string;
  billing_account_id: string;
  currency: string;
  policy: WalletPolicy;
  available_atoms: bigint;
  reserved_atoms: bigint;
  spent_atoms: bigint;
  expired_atoms: bigint;
  debt_atoms: bigint;
  credit_limit_atoms: bigint;
  credit_reserved_atoms: bigint;
  credit_policy_version: bigint;
  manual_frozen: boolean;
  evidence_disputed: boolean;
  freeze_reason: string | null;
  dirty: boolean;
};

export type LotRow = {
  id: string;
  wallet_id: string;
  enterprise_allocation_id: string | null;
  kind: "CASH" | "GRANT";
  priority: number;
  models: string[];
  operations: string[];
  expires_at_ms: number | null;
  expiry_deadline_ms: number | null;
  created_at_ms: number;
  issued_atoms: bigint;
  available_atoms: bigint;
  reserved_atoms: bigint;
  spent_atoms: bigint;
  expired_atoms: bigint;
  dirty: boolean;
};

export type SupplierCellRow = {
  account_id: string;
  currency: string;
  cell: number;
  balance_atoms: bigint;
  reserved_atoms: bigint;
  spent_atoms: bigint;
  revision: bigint;
  dirty: boolean;
};

function lotUpdates(tx: SQL, lots: readonly LotRow[]) {
  return tx`
    UPDATE public.wallet_lots AS l SET
      available_atoms = u.available_atoms,
      reserved_atoms = u.reserved_atoms,
      spent_atoms = u.spent_atoms,
      expired_atoms = u.expired_atoms
    FROM unnest(
      ${lots.map((l) => l.id)}::uuid[],
      ${lots.map((l) => l.available_atoms.toString())}::numeric[],
      ${lots.map((l) => l.reserved_atoms.toString())}::numeric[],
      ${lots.map((l) => l.spent_atoms.toString())}::numeric[],
      ${lots.map((l) => l.expired_atoms.toString())}::numeric[]
    ) AS u(id, available_atoms, reserved_atoms, spent_atoms, expired_atoms)
    WHERE l.id = u.id
  `;
}

function cellUpdates(tx: SQL, cells: readonly SupplierCellRow[]) {
  return tx`
    UPDATE public.supplier_cells AS c SET
      balance_atoms = u.balance_atoms,
      reserved_atoms = u.reserved_atoms,
      spent_atoms = u.spent_atoms,
      revision = u.revision
    FROM unnest(
      ${cells.map((c) => c.account_id)}::uuid[],
      ${cells.map((c) => c.currency)}::text[],
      ${cells.map((c) => c.cell)}::smallint[],
      ${cells.map((c) => c.balance_atoms.toString())}::numeric[],
      ${cells.map((c) => c.reserved_atoms.toString())}::numeric[],
      ${cells.map((c) => c.spent_atoms.toString())}::numeric[],
      ${cells.map((c) => c.revision.toString())}::numeric[]
    ) AS u(account_id, currency, cell, balance_atoms, reserved_atoms, spent_atoms, revision)
    WHERE c.account_id = u.account_id AND c.currency = u.currency AND c.cell = u.cell
  `;
}

export function fundStateUpdates(
  tx: SQL,
  wallets: readonly WalletRow[],
  lots: readonly LotRow[],
  cells: readonly SupplierCellRow[],
) {
  return tx`
    upd_w AS (
      UPDATE public.wallets AS w SET
        available_atoms = u.available_atoms,
        reserved_atoms = u.reserved_atoms,
        spent_atoms = u.spent_atoms,
        expired_atoms = u.expired_atoms,
        debt_atoms = u.debt_atoms,
        credit_reserved_atoms = u.credit_reserved_atoms,
        freeze_reason = u.freeze_reason
      FROM unnest(
        ${wallets.map((w) => w.id)}::uuid[],
        ${wallets.map((w) => w.available_atoms.toString())}::numeric[],
        ${wallets.map((w) => w.reserved_atoms.toString())}::numeric[],
        ${wallets.map((w) => w.spent_atoms.toString())}::numeric[],
        ${wallets.map((w) => w.expired_atoms.toString())}::numeric[],
        ${wallets.map((w) => w.debt_atoms.toString())}::numeric[],
        ${wallets.map((w) => w.credit_reserved_atoms.toString())}::numeric[],
        ${wallets.map((w) => w.freeze_reason)}::text[]
      ) AS u(id, available_atoms, reserved_atoms, spent_atoms, expired_atoms, debt_atoms, credit_reserved_atoms, freeze_reason)
      WHERE w.id = u.id
    ),
    upd_l AS (${lotUpdates(tx, lots)}),
    upd_c AS (${cellUpdates(tx, cells)})`;
}

export type JournalLine = {
  journal_id: string;
  ordinal: number;
  side: "CUSTOMER" | "SUPPLIER";
  entity_id: string;
  request_id: string | null;
  reference: string;
  kind:
    | "TRANSFER"
    | "CREDIT"
    | "SETTLE"
    | "RELEASE"
    | "REFUND"
    | "ADJUST"
    | "EXPIRE"
    | "DEBT_COLLECT"
    | "MODERATION_ABSORB"
    | "SUPPLIER_RECHARGE"
    | "SUPPLIER_COST"
    | "SUPPLIER_ADJUST";
  currency: string;
  account: string;
  atoms: bigint;
};

export function postgresState(error: unknown): string | undefined {
  return error instanceof Error && "errno" in error && typeof error.errno === "string"
    ? error.errno
    : undefined;
}

export function riskBudgetRefusal(error: unknown) {
  if (postgresState(error) !== "PGR01") return null;
  return {
    ok: false,
    code: "risk_budget_exhausted",
    message: "Inference cost budget exhausted",
  } as const;
}

const TRANSIENT_PG_STATES = new Set(["40P01", "40001", "55P03"]);

export function isTransientPgConcurrencyError(error: unknown): boolean {
  const code = postgresState(error);
  return code !== undefined && TRANSIENT_PG_STATES.has(code);
}

export class LedgerStatementCancelled extends Error {
  constructor(cause: unknown) {
    super("Ledger statement was cancelled", { cause });
  }
}

export function classifyLedgerStatementCancellation<T>(run: (tx: SQL) => Promise<T>) {
  return (tx: SQL) =>
    run(tx).catch((error: unknown) => {
      if (postgresState(error) === "57014") throw new LedgerStatementCancelled(error);
      throw error;
    });
}

export function isRetryableLedgerTransactionError(error: unknown): boolean {
  return error instanceof LedgerStatementCancelled || isTransientPgConcurrencyError(error);
}

export function holdTemporarilyUnavailable() {
  return {
    ok: false,
    code: "ledger_busy",
    message: "Funds reservation is temporarily busy",
  } as const;
}

export async function withPgConcurrencyRetry<T>(
  run: () => Promise<T>,
  maxAttempts = 4,
  shouldRetry = isTransientPgConcurrencyError,
): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await run();
    } catch (error) {
      attempt++;
      if (attempt >= maxAttempts || !shouldRetry(error)) {
        throw error;
      }
      await Bun.sleep(10 * attempt + Math.floor(Math.random() * 10));
    }
  }
}

export function parseAtoms(value: string): bigint | null {
  if (!/^(0|[1-9][0-9]{0,37})$/.test(value)) return null;
  const n = BigInt(value);
  if (n < 0n || n > MAX_ATOMS) return null;
  return n;
}

export function readWalletLotReservations(
  allocations: readonly HoldLotAllocation[],
  expectedAtoms: bigint,
): Map<string, bigint> | null {
  const reservations = new Map<string, bigint>();
  let total = 0n;
  for (const allocation of allocations) {
    if (
      typeof allocation?.lot_id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(allocation.lot_id) ||
      typeof allocation.amount_atoms !== "string"
    ) {
      return null;
    }
    const amount = parseAtoms(allocation.amount_atoms);
    if (amount === null) return null;
    total += amount;
    reservations.set(allocation.lot_id, (reservations.get(allocation.lot_id) ?? 0n) + amount);
  }
  return total === expectedAtoms ? reservations : null;
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function walletBacksReservation(
  wallet: WalletRow,
  fundedAtoms: bigint,
  creditAtoms: bigint,
  reservations: ReadonlyMap<string, bigint>,
  lots: ReadonlyMap<string, LotRow>,
): boolean {
  if (wallet.reserved_atoms < fundedAtoms || wallet.credit_reserved_atoms < creditAtoms)
    return false;
  for (const [id, amount] of reservations) {
    const lot = lots.get(id);
    if (!lot || lot.wallet_id !== wallet.id || lot.reserved_atoms < amount) return false;
  }
  return true;
}

export function parseSignedAtoms(value: string): bigint | null {
  if (!/^-?(0|[1-9][0-9]{0,37})$/.test(value)) return null;
  const n = BigInt(value);
  if (n < -MAX_ATOMS || n > MAX_ATOMS) return null;
  return n;
}

const usageDigestCache = new Map<string, string>();
const SIMPLE_ASCII_KEY = /^[a-z0-9_]+$/;
const SIMPLE_ASCII_VAL = /^[0-9.]+$/;

function isSimpleAsciiNum(val: unknown): val is string {
  if (typeof val !== "string" || val.length === 0) return false;
  for (let i = 0; i < val.length; i++) {
    const c = val.charCodeAt(i);
    if ((c < 48 || c > 57) && c !== 46) return false;
  }
  return true;
}

const STD_USAGE_KEYS = [
  "cached_input_tokens",
  "input_tokens",
  "output_tokens",
  "reasoning_tokens",
] as const;

function fastFlatCanonical(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  let count = 0;
  let stdCount = 0;
  for (const k in obj) {
    count++;
    if (
      k === "cached_input_tokens" ||
      k === "input_tokens" ||
      k === "output_tokens" ||
      k === "reasoning_tokens"
    ) {
      stdCount++;
    }
  }
  if (count === 0) return "{}";
  if (count === stdCount) {
    let out = "{";
    let stdSeen = 0;
    for (const key of STD_USAGE_KEYS) {
      const v = obj[key];
      if (v === undefined) continue;
      if (!isSimpleAsciiNum(v)) return null;
      if (stdSeen > 0) out += ",";
      out += `"${key}":"${v}"`;
      stdSeen++;
    }
    return stdSeen === stdCount ? `${out}}` : null;
  }
  if (count > 12) return null;
  const keys = Object.keys(obj);
  if (keys.length > 1) keys.sort();
  let out = "{";
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    const v = obj[k];
    if (typeof v !== "string" || !SIMPLE_ASCII_KEY.test(k) || !SIMPLE_ASCII_VAL.test(v)) {
      return null;
    }
    if (i > 0) out += ",";
    out += `"${k}":"${v}"`;
  }
  return `${out}}`;
}

function digestFlatUsage(json: string): string {
  const hit = usageDigestCache.get(json);
  if (hit !== undefined) return hit;
  const digest = new Bun.CryptoHasher("sha256").update(json).digest("hex");
  if (usageDigestCache.size >= 2048) {
    const oldest = usageDigestCache.keys().next().value;
    if (oldest !== undefined) usageDigestCache.delete(oldest);
  }
  usageDigestCache.set(json, digest);
  return digest;
}

export function usageCanonicalAndDigest(value: unknown): { json: string; digest: string } {
  const fast = fastFlatCanonical(value);
  if (fast !== null) return { json: fast, digest: digestFlatUsage(fast) };
  return {
    json: JSON.stringify(value),
    digest: new Bun.CryptoHasher("sha256").update(canonical(value)).digest("hex"),
  };
}

export function sha256Hex(value: unknown): string {
  const fast = fastFlatCanonical(value);
  return fast === null
    ? new Bun.CryptoHasher("sha256").update(canonical(value)).digest("hex")
    : digestFlatUsage(fast);
}

export function computeFreezeReason(w: WalletRow): string | null {
  if (w.evidence_disputed) return "EVIDENCE_CONFLICT";
  if (w.manual_frozen) return "MANUAL";
  if (w.debt_atoms > w.credit_limit_atoms) return "DEBT_EXCEEDS_CREDIT_LIMIT";
  if (w.debt_atoms + w.credit_reserved_atoms > w.credit_limit_atoms) return "CREDIT_LIMIT_EXCEEDED";
  return null;
}

export function walletAdmissionError(
  w: WalletRow,
): { code: "wallet_frozen" | "insufficient_balance"; message: string } | null {
  const freeze = w.freeze_reason ?? computeFreezeReason(w);
  if (freeze !== null) {
    return { code: "wallet_frozen", message: `Wallet frozen: ${freeze}` };
  }
  if (w.debt_atoms > 0n) {
    return { code: "insufficient_balance", message: "Wallet has unsettled debt" };
  }
  return null;
}

export function sortLots(lots: LotRow[], policy: WalletPolicy): LotRow[] {
  return [...lots].sort((a, b) => {
    if (policy === "GIFT_FIRST") {
      const ka = a.kind === "GRANT" ? 0 : 1;
      const kb = b.kind === "GRANT" ? 0 : 1;
      if (ka !== kb) return ka - kb;
    } else if (policy === "CASH_FIRST") {
      const ka = a.kind === "CASH" ? 0 : 1;
      const kb = b.kind === "CASH" ? 0 : 1;
      if (ka !== kb) return ka - kb;
    } else if (policy === "EARLIEST_EXPIRY") {
      const ea = a.expires_at_ms ?? Number.MAX_SAFE_INTEGER;
      const eb = b.expires_at_ms ?? Number.MAX_SAFE_INTEGER;
      if (ea !== eb) return ea - eb;
    }
    if (a.priority !== b.priority) return a.priority - b.priority;
    const ea = a.expires_at_ms ?? Number.MAX_SAFE_INTEGER;
    const eb = b.expires_at_ms ?? Number.MAX_SAFE_INTEGER;
    if (ea !== eb) return ea - eb;
    if (a.created_at_ms !== b.created_at_ms) return a.created_at_ms - b.created_at_ms;
    return a.id.localeCompare(b.id);
  });
}

export function lotExpired(lot: LotRow, marginMs = 0): boolean {
  return lot.expiry_deadline_ms !== null && lot.expiry_deadline_ms <= performance.now() + marginMs;
}

export function lotEligible(lot: LotRow, model: string, operation: string): boolean {
  if (lot.available_atoms <= 0n || lotExpired(lot)) return false;
  if (lot.models.length > 0 && !lot.models.includes(model)) return false;
  if (lot.operations.length > 0 && !lot.operations.includes(operation)) return false;
  return true;
}

export function preferredCell(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % CELL_COUNT;
}

export type SettlementLanes = 1 | 2 | 4;

export function parseSettlementLanes(raw: string | undefined): SettlementLanes {
  if (raw === undefined || raw === "") return 2;
  if (raw === "1") return 1;
  if (raw === "2") return 2;
  if (raw === "4") return 4;
  throw new Error(`Invalid LEDGER_SETTLEMENT_LANES=${raw}: expected 1, 2, or 4`);
}

export function resolveSettlementLanes(
  reservationMode: "strict" | "leased_fast",
  explicit?: SettlementLanes,
): SettlementLanes {
  if (explicit !== undefined) return explicit;
  const raw = process.env.LEDGER_SETTLEMENT_LANES;
  if (raw !== undefined && raw !== "") return parseSettlementLanes(raw);
  return reservationMode === "strict" ? 4 : 2;
}

export function supplierCellsPerLane(lanes: SettlementLanes = SETTLEMENT_LANES): number {
  return CELL_COUNT / lanes;
}

export const SETTLEMENT_LANES = parseSettlementLanes(process.env.LEDGER_SETTLEMENT_LANES);
export const SUPPLIER_CELLS_PER_LANE = supplierCellsPerLane(SETTLEMENT_LANES);
export const OUTBOX_SHARDS = 16;

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 97 && code <= 102) return code - 87;
  if (code >= 65 && code <= 70) return code - 55;
  return -1;
}

export function outboxShard(billingAccountId: string | null | undefined): number {
  if (!billingAccountId || billingAccountId.length < 36) return 0;
  const first = hexNibble(billingAccountId.charCodeAt(0));
  const last = hexNibble(billingAccountId.charCodeAt(35));
  if (first < 0 || last < 0) return 0;
  return (first ^ last) & (OUTBOX_SHARDS - 1);
}

export function walletLane(billingAccountId: string, lanes: number = SETTLEMENT_LANES): number {
  return outboxShard(billingAccountId) % lanes;
}

export function cellKey(accountId: string, currency: string, cell: number): string {
  return `${accountId}:${currency}:${cell}`;
}

export function walletKey(billingAccountId: string, currency: string): string {
  return `${billingAccountId}:${currency}`;
}

export function supplierKey(accountId: string, currency: string): string {
  return `${accountId}:${currency}`;
}

async function readDeferredWalletSpend(tx: SQL, walletId: string): Promise<bigint> {
  const [leaseSpend] = await tx<{ spent: string }[]>`
    SELECT coalesce(sum(spent_atoms), 0)::text AS spent
    FROM public.wallet_leases
    WHERE wallet_id = ${walletId}::uuid AND state = 'ACTIVE'
  `;
  return BigInt(leaseSpend?.spent ?? "0");
}

export async function addAvailableWalletFunds(
  tx: SQL,
  wallet: WalletRow,
  amount: bigint,
): Promise<void> {
  if (amount === 0n) return;
  const available = wallet.available_atoms + amount;
  let total = available + wallet.reserved_atoms;
  if (wallet.currency === SERVICE_POINTS) {
    const [refunds] = await tx<{ atoms: string }[]>`
      SELECT coalesce(sum(atoms), 0)::text AS atoms
      FROM public.point_refund_capacity WHERE wallet_id = ${wallet.id}::uuid
    `;
    total += BigInt(refunds!.atoms);
  }
  if (
    available > MAX_ATOMS ||
    (total > MAX_ATOMS && total - (await readDeferredWalletSpend(tx, wallet.id)) > MAX_ATOMS)
  ) {
    throw new DomainError(
      "wallet_balance_limit_exceeded",
      "Available balance and returnable reservations exceed the wallet amount limit",
    );
  }
  wallet.available_atoms = available;
  wallet.dirty = true;
}

export async function leaseAdjustedWallet(tx: SQL, w: WalletRow): Promise<WalletSnapshot> {
  const deferredSpent = await readDeferredWalletSpend(tx, w.id);
  return {
    id: w.id,
    billing_account_id: w.billing_account_id,
    currency: w.currency,
    policy: w.policy,
    available_atoms: w.available_atoms.toString(),
    reserved_atoms: (w.reserved_atoms - deferredSpent).toString(),
    spent_atoms: (w.spent_atoms + deferredSpent).toString(),
    expired_atoms: w.expired_atoms.toString(),
    debt_atoms: w.debt_atoms.toString(),
    credit_limit_atoms: w.credit_limit_atoms.toString(),
    credit_reserved_atoms: w.credit_reserved_atoms.toString(),
    credit_policy_version: w.credit_policy_version.toString(),
    manual_frozen: w.manual_frozen,
    evidence_disputed: w.evidence_disputed,
    freeze_reason: w.freeze_reason,
  };
}

export function toWalletRow(r: Record<string, unknown>): WalletRow {
  return {
    id: String(r.id),
    billing_account_id: String(r.billing_account_id),
    currency: String(r.currency),
    policy: r.policy as WalletPolicy,
    available_atoms: BigInt(String(r.available_atoms)),
    reserved_atoms: BigInt(String(r.reserved_atoms)),
    spent_atoms: BigInt(String(r.spent_atoms)),
    expired_atoms: BigInt(String(r.expired_atoms)),
    debt_atoms: BigInt(String(r.debt_atoms)),
    credit_limit_atoms: BigInt(String(r.credit_limit_atoms)),
    credit_reserved_atoms: BigInt(String(r.credit_reserved_atoms)),
    credit_policy_version: BigInt(String(r.credit_policy_version)),
    manual_frozen: Boolean(r.manual_frozen),
    evidence_disputed: Boolean(r.evidence_disputed),
    freeze_reason: r.freeze_reason ? String(r.freeze_reason) : null,
    dirty: false,
  };
}

function toLotRow(r: Record<string, unknown>): LotRow {
  const expiresAtMs = r.expires_at ? timestampMs(r.expires_at) : null;
  return {
    id: String(r.id),
    wallet_id: String(r.wallet_id),
    enterprise_allocation_id: r.enterprise_allocation_id
      ? String(r.enterprise_allocation_id)
      : null,
    kind: r.kind as "CASH" | "GRANT",
    priority: Number(r.priority),
    models: (r.models ?? []) as string[],
    operations: (r.operations ?? []) as string[],
    expires_at_ms: expiresAtMs,
    expiry_deadline_ms:
      expiresAtMs === null ? null : performance.now() + expiresAtMs - Number(r.now_ms),
    created_at_ms: timestampMs(r.created_at),
    issued_atoms: BigInt(String(r.issued_atoms)),
    available_atoms: BigInt(String(r.available_atoms)),
    reserved_atoms: BigInt(String(r.reserved_atoms)),
    spent_atoms: BigInt(String(r.spent_atoms)),
    expired_atoms: BigInt(String(r.expired_atoms)),
    dirty: false,
  };
}

export function toCellRow(r: Record<string, unknown>): SupplierCellRow {
  return {
    account_id: String(r.account_id),
    currency: String(r.currency),
    cell: Number(r.cell),
    balance_atoms: BigInt(String(r.balance_atoms)),
    reserved_atoms: BigInt(String(r.reserved_atoms)),
    spent_atoms: BigInt(String(r.spent_atoms)),
    revision: BigInt(String(r.revision)),
    dirty: false,
  };
}

export function journalInsert(tx: SQL, lines: readonly JournalLine[]) {
  return tx`
    INSERT INTO public.ledger_entries (
      journal_id, ordinal, side, entity_id, request_id, reference, kind, currency, account, atoms
    )
    SELECT * FROM unnest(
      ${lines.map((l) => l.journal_id)}::uuid[],
      ${lines.map((l) => l.ordinal)}::smallint[],
      ${lines.map((l) => l.side)}::text[],
      ${lines.map((l) => l.entity_id)}::uuid[],
      ${lines.map((l) => l.request_id)}::uuid[],
      ${lines.map((l) => l.reference)}::text[],
      ${lines.map((l) => l.kind)}::text[],
      ${lines.map((l) => l.currency)}::text[],
      ${lines.map((l) => l.account)}::text[],
      ${lines.map((l) => l.atoms.toString())}::numeric[]
    )
  `;
}

export async function insertJournalLines(tx: SQL, lines: JournalLine[]): Promise<void> {
  if (!lines.length) return;
  await journalInsert(tx, lines);
}

export type SupplierFundingScope = Pick<SupplierCellRow, "account_id" | "currency">;

export async function isolateSupplierAccounts(
  tx: SQL,
  scopes: readonly SupplierFundingScope[],
): Promise<number | undefined> {
  if (!scopes.length) return undefined;
  const [epoch] = await tx<{ version: number | null }[]>`
    SELECT public.isolate_underfunded_supplier_accounts(
      ${scopes.map((scope) => scope.account_id)}::uuid[],
      ${scopes.map((scope) => scope.currency)}::text[]
    ) AS version
  `;
  return epoch?.version ?? undefined;
}

export async function lockLots(
  tx: SQL,
  condition: SQL.Query<unknown>,
  nowait = false,
): Promise<LotRow[]> {
  const rows = await tx`
    SELECT locked.*,
      floor(extract(epoch from max(clock_timestamp()) OVER ()) * 1000)::bigint AS now_ms
    FROM (
      SELECT id, wallet_id, enterprise_allocation_id, kind, priority, models, operations, expires_at, created_at,
        issued_atoms::text, available_atoms::text, reserved_atoms::text, spent_atoms::text,
        expired_atoms::text
      FROM public.wallet_lots WHERE ${condition} ORDER BY id FOR NO KEY UPDATE ${nowait ? tx`NOWAIT` : tx``}
    ) locked
  `;
  return rows.map((row: Record<string, unknown>) => toLotRow(row));
}

export function walletColumns(tx: SQL) {
  return tx`
    id, billing_account_id, currency, policy,
    available_atoms::text, reserved_atoms::text, spent_atoms::text, expired_atoms::text,
    debt_atoms::text, credit_limit_atoms::text, credit_reserved_atoms::text,
    credit_policy_version::text, manual_frozen, evidence_disputed, freeze_reason
  `;
}

export async function lockLotsById(
  tx: SQL,
  lotIds: readonly string[],
  nowait = false,
): Promise<Map<string, LotRow>> {
  const lotsById = new Map<string, LotRow>();
  if (!lotIds.length) return lotsById;
  for (const lot of await lockLots(tx, tx`id = ANY(${lotIds}::uuid[])`, nowait)) {
    lotsById.set(lot.id, lot);
  }
  return lotsById;
}

export async function flushDirtyWallets(tx: SQL, walletRows: Iterable<WalletRow>): Promise<void> {
  const dirty = [...walletRows].filter((w) => w.dirty);
  if (!dirty.length) return;
  await tx`
    UPDATE public.wallets AS w SET
      available_atoms = u.available_atoms,
      reserved_atoms = u.reserved_atoms,
      spent_atoms = u.spent_atoms,
      expired_atoms = u.expired_atoms,
      debt_atoms = u.debt_atoms,
      credit_reserved_atoms = u.credit_reserved_atoms,
      evidence_disputed = u.evidence_disputed,
      freeze_reason = u.freeze_reason
    FROM unnest(
      ${dirty.map((w) => w.id)}::uuid[],
      ${dirty.map((w) => w.available_atoms.toString())}::numeric[],
      ${dirty.map((w) => w.reserved_atoms.toString())}::numeric[],
      ${dirty.map((w) => w.spent_atoms.toString())}::numeric[],
      ${dirty.map((w) => w.expired_atoms.toString())}::numeric[],
      ${dirty.map((w) => w.debt_atoms.toString())}::numeric[],
      ${dirty.map((w) => w.credit_reserved_atoms.toString())}::numeric[],
      ${dirty.map((w) => w.evidence_disputed)}::boolean[],
      ${dirty.map((w) => w.freeze_reason)}::text[]
    ) AS u(id, available_atoms, reserved_atoms, spent_atoms, expired_atoms, debt_atoms, credit_reserved_atoms, evidence_disputed, freeze_reason)
    WHERE w.id = u.id
  `;
}

export async function flushDirtyLots(tx: SQL, lots: Iterable<LotRow>): Promise<void> {
  const dirty = [...lots].filter((l) => l.dirty);
  if (!dirty.length) return;
  await lotUpdates(tx, dirty);
}

export async function flushDirtyCells(tx: SQL, cells: Iterable<SupplierCellRow>): Promise<void> {
  const dirty = [...cells].filter((c) => c.dirty);
  if (!dirty.length) return;
  await cellUpdates(tx, dirty);
}

export function expireLotsInMemory(
  wallet: WalletRow,
  lots: LotRow[],
  journals: JournalLine[],
): bigint {
  let expiredTotal = 0n;
  for (const lot of lots) {
    if (lot.available_atoms > 0n && lotExpired(lot)) {
      const amt = lot.available_atoms;
      lot.available_atoms = 0n;
      lot.expired_atoms += amt;
      lot.dirty = true;
      wallet.available_atoms -= amt;
      wallet.expired_atoms += amt;
      wallet.dirty = true;
      expiredTotal += amt;
      const jid = crypto.randomUUID();
      journals.push(
        {
          journal_id: jid,
          ordinal: 0,
          side: "CUSTOMER",
          entity_id: wallet.id,
          request_id: null,
          reference: `expire:${lot.id}:${jid}`,
          kind: "EXPIRE",
          currency: wallet.currency,
          account: `lot:${lot.id}:available`,
          atoms: -amt,
        },
        {
          journal_id: jid,
          ordinal: 1,
          side: "CUSTOMER",
          entity_id: wallet.id,
          request_id: null,
          reference: `expire:${lot.id}:${jid}`,
          kind: "EXPIRE",
          currency: wallet.currency,
          account: `lot:${lot.id}:expired`,
          atoms: amt,
        },
      );
    }
  }
  return expiredTotal;
}
