import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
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

import { insertJournalLines } from "../../packages/ledger/src/funds.ts";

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
  const addChannel = async (
    accountId: string,
    label: string,
  ): ReturnType<typeof catalog.upsertChannel> => {
    const input = {
      account_id: accountId,
      name: `chan-${label}`,
      base_url: `https://${label}.invalid/v1`,
      secret_ciphertext: `enc-${label}`,
      rpm: 10000,
      concurrency: 1000,
    };
    const request = { ...input, adapter_version_id: builtinAdapterVersionId("openai") };
    const channel = await catalog.upsertChannel(request);
    await catalog.verifyChannelConnection(channel.id, channel.connection_revision, true);
    return catalog.upsertChannel({
      ...request,
      id: channel.id,
      state: "ACTIVE",
      expected_connection_revision: channel.connection_revision,
    });
  };
  const channelA = await addChannel(accountA.id, "a");
  const channelB = await addChannel(accountB.id, "b");
  const channelC = await addChannel(accountC.id, "c");
  await db.begin(async (tx) => {
    await tx`INSERT INTO public.models (name, operations, routing_strategy, max_output_tokens)
      VALUES ('gpt-4o', ARRAY['chat'], 'WEIGHTED', 4096)
      ON CONFLICT (name) DO UPDATE SET operations = EXCLUDED.operations,
        routing_strategy = EXCLUDED.routing_strategy, max_output_tokens = EXCLUDED.max_output_tokens,
        enabled = true`;
    await tx`UPDATE public.config_epoch SET version = version + 1, updated_at = now() WHERE id = 1`;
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

export async function readHistoricalAdapterReplacement(db: SQL, adapterVersionId: string) {
  const [replacement] = await db<{ id: string }[]>`
    WITH RECURSIVE successors(id) AS (
      SELECT new_id FROM public.provider_revision_replacements WHERE old_id = ${adapterVersionId}
      UNION
      SELECT mapping.new_id FROM public.provider_revision_replacements mapping
      JOIN successors ON successors.id = mapping.old_id
    )
    SELECT id FROM successors
    WHERE NOT EXISTS (
      SELECT FROM public.provider_revision_replacements WHERE old_id = successors.id
    )
  `;
  return replacement?.id;
}
