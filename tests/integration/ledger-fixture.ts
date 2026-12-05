import { SQL } from "bun";
import { expect } from "bun:test";
import {
  createCatalogRepository,
  createDatabase,
  createLedgerEngine,
  migrate,
  type AsyncTaskRecord,
  type AcquireHoldInput,
  type CommitTerminalInput,
} from "@gateway/ledger";

import gatewayManifest from "../../packages/ledger/src/migrations/manifest.json";
import { insertJournalLines } from "../../packages/ledger/src/funds.ts";
import { repairProviderRevisionDigests } from "../../packages/ledger/src/migrations/0020_provider_revision_digests.ts";

const fixtureResources = new WeakMap<SQL, AsyncDisposableStack>();

function fixtureLedger(db: SQL) {
  const resources = fixtureResources.get(db);
  if (!resources) throw new Error("A ledger fixture requires a database owned by withLedgerDb");
  const ledger = createLedgerEngine(db, { batchWindowMs: 2, maxBatchSize: 64 });
  resources.defer(() => ledger.drain());
  return ledger;
}

export async function withLedgerDb(
  run: (db: SQL, dbUrl: string) => Promise<void>,
  initialize: (db: SQL) => Promise<void> = migrate,
): Promise<void> {
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL required");
  const name = `gateway_v4_ledger_${crypto.randomUUID().replaceAll("-", "")}`;
  await using resources = new AsyncDisposableStack();
  const owner = createDatabase(base, 1);
  resources.defer(() => owner.close({ timeout: 1 }));
  await owner.unsafe(`CREATE DATABASE ${name}`);
  resources.defer(async () => {
    await owner.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });
  const url = new URL(base);
  url.pathname = `/${name}`;
  const db = createDatabase(url.toString(), 16);
  resources.defer(() => db.close({ timeout: 1 }));
  fixtureResources.set(db, resources);
  try {
    await initialize(db);
    await run(db, url.toString());
  } finally {
    fixtureResources.delete(db);
  }
}

export async function migrateGatewayThrough(
  db: SQL,
  version: number,
  afterVersion = 0,
): Promise<void> {
  const root = new URL("../../packages/ledger/src/database.ts", import.meta.url);
  await db.begin(async (tx) => {
    for (const migration of gatewayManifest.migrations.filter(
      (entry) => entry.version > afterVersion && entry.version <= version,
    )) {
      for (const { path } of migration.files) {
        if (path === "./migrations/0020_provider_revision_digests.ts")
          await repairProviderRevisionDigests(tx);
        else await tx.unsafe(await Bun.file(new URL(path, root)).text());
      }
      const checksum = new Bun.CryptoHasher("sha256")
        .update(JSON.stringify(migration))
        .digest("hex");
      await tx`INSERT INTO public.schema_migrations (version, checksum, manifest)
    VALUES (${migration.version}, ${checksum}, ${migration}::jsonb)`;
    }
  });
}

export async function seedLegacyCashCredit(
  db: SQL,
  billingAccountId: string,
  currency: string,
  amount: bigint,
): Promise<void> {
  await db.begin(async (tx) => {
    const [wallet] = await tx<{ id: string }[]>`
      SELECT id::text FROM public.wallets
      WHERE billing_account_id = ${billingAccountId} AND currency = ${currency}
      FOR NO KEY UPDATE
    `;
    if (!wallet) throw new Error("Legacy funding fixture requires an existing wallet");
    const lotId = crypto.randomUUID();
    const reference = `legacy-credit:${lotId}`;
    const journalId = crypto.randomUUID();
    await tx`
      INSERT INTO public.wallet_lots (id, wallet_id, external_ref, kind, issued_atoms, available_atoms)
      VALUES (${lotId}, ${wallet.id}, ${reference}, 'CASH', ${String(amount)}::numeric, ${String(amount)}::numeric)
    `;
    await tx`
      UPDATE public.wallets SET available_atoms = available_atoms + ${String(amount)}::numeric
      WHERE id = ${wallet.id}
    `;
    await insertJournalLines(tx, [
      {
        journal_id: journalId,
        ordinal: 0,
        side: "CUSTOMER",
        entity_id: wallet.id,
        request_id: null,
        reference,
        kind: "CREDIT",
        currency,
        account: `lot:${lotId}:available`,
        atoms: amount,
      },
      {
        journal_id: journalId,
        ordinal: 1,
        side: "CUSTOMER",
        entity_id: wallet.id,
        request_id: null,
        reference,
        kind: "CREDIT",
        currency,
        account: "system:funding",
        atoms: -amount,
      },
    ]);
  });
}

export async function prepareLegacyLedgerFixture(db: SQL) {
  const enterpriseSchema = new URL(
    "../../packages/ledger/src/migrations/0018_enterprise_allocations.sql",
    import.meta.url,
  );
  await db.begin(async (tx) => {
    await tx.unsafe(await Bun.file(enterpriseSchema).text());
    await tx.unsafe(`
      ALTER TABLE public.billing_accounts
        ADD COLUMN IF NOT EXISTS routing_preferences jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE public.api_keys
        ADD COLUMN IF NOT EXISTS rpm integer,
        ADD COLUMN IF NOT EXISTS tpm bigint,
        ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[];
    `);
  });
  return () =>
    db.begin(async (tx) => {
      await tx.unsafe(`
      ALTER TABLE public.billing_accounts DROP COLUMN IF EXISTS routing_preferences;
      ALTER TABLE public.api_keys
        DROP COLUMN IF EXISTS rpm,
        DROP COLUMN IF EXISTS tpm,
        DROP COLUMN IF EXISTS tags;
      ALTER TABLE public.billing_holds DROP COLUMN enterprise_member_id;
      ALTER TABLE public.api_keys DROP COLUMN enterprise_member_id;
      ALTER TABLE public.wallet_lots
        DROP COLUMN enterprise_allocation_id,
        DROP COLUMN enterprise_source_lot_id,
        DROP CONSTRAINT wallet_lots_issued_atoms_check,
        ADD CONSTRAINT wallet_lots_issued_atoms_check CHECK (issued_atoms > 0);
      DROP TABLE public.enterprise_settlement_overruns, public.enterprise_allocations,
        public.enterprise_members, public.enterprise_accounts;
    `);
    });
}

export async function seedFixture(db: SQL) {
  const catalog = createCatalogRepository(db);
  const ledger = fixtureLedger(db);
  const billingAccount = await catalog.upsertBillingAccount({
    name: "ledger-fixture",
    currency: "PTS",
    rpm: 10000,
    tpm: 10000000,
    concurrency: 1000,
  });
  const accountA = await catalog.upsertUpstreamAccount({ name: `acct-a-${crypto.randomUUID()}` });
  const accountB = await catalog.upsertUpstreamAccount({ name: `acct-b-${crypto.randomUUID()}` });
  const accountC = await catalog.upsertUpstreamAccount({ name: `acct-c-${crypto.randomUUID()}` });
  const channelA = await catalog.upsertChannel({
    account_id: accountA.id,
    name: "chan-a",
    kind: "openai",
    base_url: "https://a.invalid/v1",
    secret_ciphertext: "enc-a",
    rpm: 10000,
    concurrency: 1000,
  });
  const channelB = await catalog.upsertChannel({
    account_id: accountB.id,
    name: "chan-b",
    kind: "openai",
    base_url: "https://b.invalid/v1",
    secret_ciphertext: "enc-b",
    rpm: 10000,
    concurrency: 1000,
  });
  const channelC = await catalog.upsertChannel({
    account_id: accountC.id,
    name: "chan-c",
    kind: "openai",
    base_url: "https://c.invalid/v1",
    secret_ciphertext: "enc-c",
    rpm: 10000,
    concurrency: 1000,
  });
  await catalog.upsertModel({
    name: "gpt-4o",
    operations: ["chat"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 4096,
  });
  const billingPrice = await catalog.createPriceVersion({
    side: "CUSTOMER",
    currency: "PTS",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: "1", denominator: "3" },
      output_tokens: { numerator: "1", denominator: "3" },
    },
  });
  const flatBillingPrice = await catalog.createPriceVersion({
    side: "CUSTOMER",
    currency: "PTS",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: "1", denominator: "1" },
      output_tokens: { numerator: "1", denominator: "1" },
    },
  });
  const costPrice = await catalog.createPriceVersion({
    side: "SUPPLIER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: {
      input_tokens: { numerator: "1", denominator: "2" },
      output_tokens: { numerator: "1", denominator: "2" },
    },
  });
  await ledger.rechargeSupplier({
    account_id: accountA.id,
    currency: "USD",
    external_ref: "init-a",
    amount_atoms: "1000000",
  });
  await ledger.rechargeSupplier({
    account_id: accountB.id,
    currency: "USD",
    external_ref: "init-b",
    amount_atoms: "1000000",
  });
  await ledger.rechargeSupplier({
    account_id: accountC.id,
    currency: "USD",
    external_ref: "init-c",
    amount_atoms: "1000000",
  });
  return {
    catalog,
    ledger,
    billingAccount,
    accountA,
    accountB,
    accountC,
    channelA,
    channelB,
    channelC,
    billingPrice,
    flatBillingPrice,
    costPrice,
  };
}

export async function seedPre0004Fixture(db: SQL) {
  const restoreLegacySchema = await prepareLegacyLedgerFixture(db);
  const ledger = fixtureLedger(db);
  const billingAccountId = crypto.randomUUID();
  const walletId = crypto.randomUUID();
  const accountId = crypto.randomUUID();
  const channelId = crypto.randomUUID();
  const billingPriceId = crypto.randomUUID();
  const costPriceId = crypto.randomUUID();
  await db`INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency) VALUES (${billingAccountId}::uuid, 'pre-0004-acct', 'PTS', 10000, 10000000, 1000)`;
  await db`INSERT INTO public.wallets (id, billing_account_id, currency) VALUES (${walletId}::uuid, ${billingAccountId}::uuid, 'PTS')`;
  await db`INSERT INTO public.upstream_accounts (id, name, state) VALUES (${accountId}::uuid, ${`acct-pre0004-${crypto.randomUUID()}`}, 'ACTIVE')`;
  await db`INSERT INTO public.channels (id, account_id, name, kind, base_url, secret_ciphertext, rpm, concurrency, enabled) VALUES (${channelId}::uuid, ${accountId}::uuid, 'chan-pre0004', 'openai', 'https://a.invalid/v1', 'enc-a', 10000, 1000, false)`;
  const custDigest = "a".repeat(64);
  const supDigest = "b".repeat(64);
  await db`INSERT INTO public.price_versions (id, side, currency, basis, rates, ceilings, source_digest) VALUES (${billingPriceId}::uuid, 'CUSTOMER', 'PTS', 'PROVIDER_USAGE', '{"input_tokens":{"numerator":"1","denominator":"3"},"output_tokens":{"numerator":"1","denominator":"3"}}'::jsonb, '{}'::jsonb, ${custDigest}), (${costPriceId}::uuid, 'SUPPLIER', 'USD', 'PROVIDER_USAGE', '{"input_tokens":{"numerator":"1","denominator":"2"},"output_tokens":{"numerator":"1","denominator":"2"}}'::jsonb, '{}'::jsonb, ${supDigest})`;
  await ledger.rechargeSupplier({
    account_id: accountId,
    currency: "USD",
    external_ref: "pre-0004-sup",
    amount_atoms: "1000000",
  });
  return {
    restoreLegacySchema,
    ledger,
    billingAccount: { id: billingAccountId },
    accountA: { id: accountId },
    channelA: { id: channelId },
    billingPrice: { id: billingPriceId },
    costPrice: { id: costPriceId },
  };
}

type AsyncTaskFixtureInput = Pick<
  AsyncTaskRecord,
  | "id"
  | "request_id"
  | "charge_id"
  | "billing_account_id"
  | "api_key_id"
  | "channel_id"
  | "model"
  | "operation"
  | "upstream_task_id"
> &
  Partial<Pick<AsyncTaskRecord, "status">>;

export async function insertAsyncTaskFixture(
  db: SQL,
  input: AsyncTaskFixtureInput,
): Promise<AsyncTaskRecord> {
  const [task] = await db<AsyncTaskRecord[]>`
    INSERT INTO public.async_tasks
      (id, request_id, charge_id, billing_account_id, api_key_id, channel_id, model, operation,
       upstream_task_id, status)
    VALUES
      (${input.id}, ${input.request_id}, ${input.charge_id}, ${input.billing_account_id},
       ${input.api_key_id}, ${input.channel_id}, ${input.model}, ${input.operation},
       ${input.upstream_task_id}, ${input.status ?? "QUEUED"})
    RETURNING *
  `;
  return task!;
}

export async function getAsyncTaskFixture(db: SQL, id: string): Promise<AsyncTaskRecord | null> {
  const [task] = await db<AsyncTaskRecord[]>`SELECT * FROM public.async_tasks WHERE id = ${id}`;
  return task ?? null;
}

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type LedgerEngine = ReturnType<typeof createLedgerEngine>;

export function makeChatCommit(
  f: Fixture,
  requestId: string,
  attemptId: string,
  billingAccountId: string,
  inputTokens = "60",
  outputTokens = "40",
  extra: Partial<CommitTerminalInput> = {},
): CommitTerminalInput {
  return {
    request_id: requestId,
    billing_account_id: billingAccountId,
    selected_attempt_id: attemptId,
    channel_id: f.channelA.id,
    billing_price_id: f.flatBillingPrice.id,
    cost_version_id: f.costPrice.id,
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
    billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
    billing_basis: "PROVIDER_USAGE",
    supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
    supplier_currency: "USD",
    ...extra,
  };
}

export async function acquireChatHold(
  ledger: LedgerEngine,
  f: Fixture,
  billingAccountId: string,
  expiresAt: string,
  overrides: Partial<AcquireHoldInput> = {},
) {
  const requestId = overrides.request_id ?? crypto.randomUUID();
  const attemptId = overrides.attempt_id ?? crypto.randomUUID();
  const res = await ledger.acquireHold({
    request_id: requestId,
    attempt_id: attemptId,
    billing_account_id: billingAccountId,
    currency: "PTS",
    operation: "chat",
    model: "gpt-4o",
    idempotency_key: null,
    fingerprint: "",
    customer_atoms: "200",
    supplier_account_id: f.accountA.id,
    supplier_channel_id: f.channelA.id,
    supplier_currency: "USD",
    supplier_atoms: "100",
    expires_at: expiresAt,
    ...overrides,
  });
  return { res, requestId, attemptId };
}

export async function warmChatLeases(
  ledger: LedgerEngine,
  f: Fixture,
  billingAccountId: string,
  expiresAt: string,
  count = 16,
) {
  const warm = await Promise.all(
    Array.from({ length: count }, () => acquireChatHold(ledger, f, billingAccountId, expiresAt)),
  );
  expect(warm.every((w) => w.res.ok)).toBe(true);
  await Promise.all(warm.map((w) => ledger.releaseHold(w.requestId)));
}
