import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SQL } from "bun";
import { eq } from "drizzle-orm";
import { once } from "node:events";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  SCHEMA_VERSION,
  asyncTasks,
  checkDbReadiness,
  createDbPool,
  createDrizzle,
  currencies,
  fastUuidV7,
  getPartitionRunwayMonths,
  loadCompiledPricingPlan,
  migrateDatabase,
  organizations,
  platformSettings,
  prepareInferenceRequestLogsMonth,
  queryPricingRules,
  wallets,
} from "../index.ts";

const PG_BIN = process.env.PG_TOOLS_DIRECTORY ?? "/opt/homebrew/opt/postgresql@17/bin";
const PG_USER = "v6_hardening_pg";
const TEST_DB_NAME = "stg_v6_hardening_test";

async function findFreePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object") {
    throw new Error("Failed to allocate local port");
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

async function runPgBin(name: string, args: string[]): Promise<string> {
  const proc = Bun.spawn([join(PG_BIN, name), ...args], { stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (exitCode !== 0) {
    throw new Error(`${name} exited with ${exitCode}: ${stdout}\n${stderr}`);
  }
  return stdout;
}

function addUtcMonths(month: string, offset: number): string {
  const [yearPart, monthPart] = month.split("-");
  const date = new Date(Date.UTC(Number(yearPart), Number(monthPart) - 1 + offset, 1));
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function extractPgCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as { errno?: unknown; code?: unknown; cause?: unknown };
  if (typeof record.errno === "string") return record.errno;
  if (typeof record.code === "string") return record.code;
  if (record.cause && typeof record.cause === "object") {
    const cause = record.cause as { errno?: unknown; code?: unknown };
    if (typeof cause.errno === "string") return cause.errno;
    if (typeof cause.code === "string") return cause.code;
  }
  return undefined;
}

async function expectPgError(operation: () => Promise<unknown>, expectedCode: string) {
  try {
    await operation();
  } catch (error) {
    expect(extractPgCode(error), `Expected PG ${expectedCode}, got ${String(error)}`).toBe(
      expectedCode,
    );
    return;
  }
  throw new Error(`Expected SQL operation to fail with ${expectedCode}`);
}

let tempDir = "";
let pgDataDir = "";
let port = 0;
let db!: SQL;

beforeAll(async () => {
  tempDir = await mkdtemp("/tmp/stg-v6-hardening-");
  pgDataDir = join(tempDir, "pgdata");
  port = await findFreePort();

  await runPgBin("initdb", [
    "-D",
    pgDataDir,
    "-U",
    PG_USER,
    "-A",
    "trust",
    "--encoding=UTF8",
    "--no-locale",
  ]);
  await appendFile(
    join(pgDataDir, "postgresql.conf"),
    `\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = '${tempDir}'\nmax_connections = 64\nshared_buffers = 64MB\n`,
  );
  await runPgBin("pg_ctl", [
    "-w",
    "-t",
    "15",
    "-D",
    pgDataDir,
    "-l",
    join(tempDir, "postgres.log"),
    "-o",
    `-p ${port}`,
    "start",
  ]);

  const adminDb = createDbPool(`postgres://${PG_USER}@127.0.0.1:${port}/postgres`, "migration");
  try {
    await adminDb.unsafe(`CREATE DATABASE ${TEST_DB_NAME}`);
  } finally {
    await adminDb.close({ timeout: 2 });
  }

  db = createDbPool(`postgres://${PG_USER}@127.0.0.1:${port}/${TEST_DB_NAME}`, "migration");
});

afterAll(async () => {
  if (db) await db.close({ timeout: 2 }).catch(() => undefined);
  if (pgDataDir) {
    await runPgBin("pg_ctl", ["-w", "-t", "15", "-D", pgDataDir, "-m", "immediate", "stop"]).catch(
      () => undefined,
    );
  }
  if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
});

describe("0011_v6_integrity_and_pricing_hardening migration and runtime guards", () => {
  test("backfills is_dedicated on upgrade from 0010, prevents deleted override VIP promotion, and preserves V15 zero resurrection", async () => {
    expect(await migrateDatabase(db, 2026122501)).toBe(2026122501);

    const modelId = fastUuidV7();
    const vipOrgId = fastUuidV7();
    const stdV1Id = fastUuidV7();
    const stdV2Id = fastUuidV7();
    const overrideCardId = fastUuidV7();
    const modifierCardId = fastUuidV7();
    const overrideId = fastUuidV7();
    const modifierId = fastUuidV7();

    await db`
      INSERT INTO public.models (id, public_id, display_name, provider_family)
      VALUES (${modelId}::uuid, 'm0011-pricing', 'M0011 Pricing', 'openai')
    `;
    await db`
      INSERT INTO public.organizations (id, name, slug, kind, settlement_currency, referral_code)
      VALUES (${vipOrgId}::uuid, 'VIP Org', 'vip-org-0011', 'TEAM', 'USD', 'REF0011VIP')
    `;
    await db`
      INSERT INTO public.wallets (organization_id, currency)
      VALUES (${vipOrgId}::uuid, 'USD')
    `;
    await db`
      INSERT INTO public.price_versions (
        id, model_id, operation, side, currency, rates, version, effective_from, effective_to, source_digest
      ) VALUES
        (${stdV1Id}::uuid, ${modelId}::uuid, '*', 'CUSTOMER', 'USD', '{"input_tokens":{"numerator":"1000","denominator":"1"}}'::jsonb, 1, '2026-01-01T00:00:00Z'::timestamptz, NULL, ${"1".repeat(64)}),
        (${stdV2Id}::uuid, ${modelId}::uuid, '*', 'CUSTOMER', 'USD', '{"input_tokens":{"numerator":"1500","denominator":"1"}}'::jsonb, 2, '2026-02-01T00:00:00Z'::timestamptz, '2026-03-01T00:00:00Z'::timestamptz, ${"2".repeat(64)}),
        (${overrideCardId}::uuid, ${modelId}::uuid, '*', 'CUSTOMER', 'USD', '{"input_tokens":{"numerator":"500","denominator":"1"}}'::jsonb, 3, '2026-01-01T00:00:00Z'::timestamptz, NULL, ${"3".repeat(64)}),
        (${modifierCardId}::uuid, ${modelId}::uuid, '*', 'CUSTOMER', 'USD', '{"input_tokens":{"numerator":"700","denominator":"1"}}'::jsonb, 4, '2026-01-01T00:00:00Z'::timestamptz, NULL, ${"4".repeat(64)})
    `;
    await db`
      INSERT INTO public.org_pricing_overrides (
        id, organization_id, model_id, operation, override_kind, price_version_id, enabled
      ) VALUES (
        ${overrideId}::uuid, ${vipOrgId}::uuid, ${modelId}::uuid, '*', 'EXACT_PRICE', ${overrideCardId}::uuid, true
      )
    `;
    await db`
      INSERT INTO public.pricing_modifiers (
        id, name, layer, kind, stacking, priority, enabled, rate_card_price_version_id
      ) VALUES (
        ${modifierId}::uuid, 'Dedicated Card Mod', 'COMMERCIAL', 'EXACT_RATE_CARD', 'MULTIPLY', 10, true, ${modifierCardId}::uuid
      )
    `;

    expect(await migrateDatabase(db)).toBe(SCHEMA_VERSION);

    const flags = await db<{ id: string; is_dedicated: boolean }[]>`
      SELECT id, is_dedicated FROM public.price_versions WHERE model_id = ${modelId}::uuid ORDER BY version ASC
    `;
    expect([...flags]).toEqual([
      { id: stdV1Id, is_dedicated: false },
      { id: stdV2Id, is_dedicated: false },
      { id: overrideCardId, is_dedicated: true },
      { id: modifierCardId, is_dedicated: true },
    ]);

    await db`DELETE FROM public.org_pricing_overrides WHERE id = ${overrideId}::uuid`;
    await db`DELETE FROM public.pricing_modifiers WHERE id = ${modifierId}::uuid`;

    const rulesFeb = await queryPricingRules(db, "2026-02-15T00:00:00.000Z");
    expect(rulesFeb.activePriceRows.map((row) => row.id)).toEqual([stdV2Id]);

    const rulesApr = await queryPricingRules(db, "2026-04-01T00:00:00.000Z");
    expect(rulesApr.activePriceRows.filter((row) => row.model_id === modelId)).toHaveLength(0);

    const compiledFeb = await loadCompiledPricingPlan(db, {
      ratedAtIso: "2026-02-15T00:00:00.000Z",
    });
    expect(
      compiledFeb.pricingPlan.cardsBySideModel.CUSTOMER.get("m0011-pricing")?.map((c) => c.id),
    ).toEqual([stdV2Id]);
  });

  test("enforces currencies minor_digits <= decimals, async_tasks request_pricing_context, payment_orders UPDATE trigger, and all financial locks", async () => {
    const orm = createDrizzle(db);

    await expectPgError(
      () =>
        orm.insert(currencies).values({
          code: "BAD",
          name: "Bad Currency",
          symbol: "B",
          decimals: 1,
          minorDigits: 2,
          kind: "FIAT",
        }),
      "23514",
    );

    const baseOrgId = fastUuidV7();
    const otherOrgId = fastUuidV7();
    const modelId = fastUuidV7();
    await orm.insert(organizations).values([
      {
        id: baseOrgId,
        name: "Base Org",
        slug: "base-org-0011",
        kind: "TEAM",
        settlementCurrency: "USD",
        referralCode: "REFBASE11",
      },
      {
        id: otherOrgId,
        name: "Other Org",
        slug: "other-org-0011",
        kind: "TEAM",
        settlementCurrency: "CNY",
        referralCode: "REFOTHR11",
      },
    ]);
    await orm.insert(wallets).values([
      { organizationId: baseOrgId, currency: "USD" },
      { organizationId: otherOrgId, currency: "CNY" },
    ]);
    await db`
      INSERT INTO public.models (id, public_id, display_name, provider_family)
      VALUES (${modelId}::uuid, 'm0011-lock', 'M0011 Lock', 'openai')
    `;

    const taskId = fastUuidV7();
    await orm.insert(asyncTasks).values({
      id: taskId,
      requestId: fastUuidV7(),
      organizationId: baseOrgId,
      modelPublicId: "m0011-lock",
      operation: "videos",
      requestPricingContext: { resolution: "1080p", seconds: 5 },
    });
    const [storedTask] = await orm.select().from(asyncTasks).where(eq(asyncTasks.id, taskId));
    expect(storedTask?.requestPricingContext).toEqual({ resolution: "1080p", seconds: 5 });

    await expectPgError(
      () =>
        db`
          INSERT INTO public.async_tasks (
            id, request_id, organization_id, model_public_id, operation, request_pricing_context
          ) VALUES (
            ${fastUuidV7()}::uuid, ${fastUuidV7()}::uuid, ${baseOrgId}::uuid, 'm0011-lock', 'videos', '[1,2]'::jsonb
          )
        `,
      "23514",
    );

    const poId = fastUuidV7();
    await db`
      INSERT INTO public.payment_orders (
        id, organization_id, kind, provider, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms
      ) VALUES (
        ${poId}::uuid, ${baseOrgId}::uuid, 'TOPUP', 'stripe', 'USD', 100, 'USD', 1000000000
      )
    `;
    await expectPgError(
      () => db`UPDATE public.payment_orders SET credit_currency = 'CNY' WHERE id = ${poId}::uuid`,
      "23514",
    );
    await expectPgError(
      () =>
        db`UPDATE public.payment_orders SET organization_id = ${otherOrgId}::uuid WHERE id = ${poId}::uuid`,
      "23514",
    );

    const lockKinds = [
      "wallet_grants",
      "api_key_spend_buckets",
      "redeem_code_claims",
      "referral_rewards",
      "invoices",
      "usage_daily_rollups",
      "nonzero_wallet",
    ] as const;

    for (let i = 0; i < lockKinds.length; i++) {
      const kind = lockKinds[i]!;
      const orgId = fastUuidV7();
      await orm.insert(organizations).values({
        id: orgId,
        name: `Lock0011 ${kind}`,
        slug: `lock0011-${i}`,
        kind: "TEAM",
        settlementCurrency: "USD",
        referralCode: `REFLK11_${i}`,
      });
      await orm.insert(wallets).values({
        organizationId: orgId,
        currency: "USD",
        cashAtoms: kind === "nonzero_wallet" ? 42n : 0n,
      });

      if (kind === "wallet_grants") {
        await db`
          INSERT INTO public.wallet_grants (organization_id, currency, source, initial_atoms, remaining_atoms)
          VALUES (${orgId}::uuid, 'USD', 'ADMIN_GRANT', 100, 100)
        `;
      } else if (kind === "api_key_spend_buckets") {
        const keyId = fastUuidV7();
        await db`
          INSERT INTO public.api_keys (id, organization_id, name, key_prefix, key_hash)
          VALUES (${keyId}::uuid, ${orgId}::uuid, 'k', 'sk_test', ${`hash_0011_${i}`})
        `;
        await db`
          INSERT INTO public.api_key_spend_buckets (api_key_id, window_key, currency, spent_atoms)
          VALUES (${keyId}::uuid, '2026-01', 'USD', 10)
        `;
      } else if (kind === "redeem_code_claims") {
        const codeId = fastUuidV7();
        const grantId = fastUuidV7();
        await db`
          INSERT INTO public.redeem_codes (id, code_hash, code_prefix, currency, grant_atoms)
          VALUES (${codeId}::uuid, ${`rc_0011_${i}`}, 'RC', 'USD', 100)
        `;
        await db`
          INSERT INTO public.wallet_grants (id, organization_id, currency, source, initial_atoms, remaining_atoms)
          VALUES (${grantId}::uuid, ${baseOrgId}::uuid, 'USD', 'REDEEM_CODE', 100, 100)
        `;
        await db`
          INSERT INTO public.redeem_code_claims (code_id, organization_id, wallet_grant_id)
          VALUES (${codeId}::uuid, ${orgId}::uuid, ${grantId}::uuid)
        `;
      } else if (kind === "referral_rewards") {
        const grantId = fastUuidV7();
        await db`
          INSERT INTO public.wallet_grants (id, organization_id, currency, source, initial_atoms, remaining_atoms)
          VALUES (${grantId}::uuid, ${baseOrgId}::uuid, 'USD', 'REFERRAL_REWARD', 100, 100)
        `;
        await db`
          INSERT INTO public.referral_rewards (
            referrer_org_id, referee_org_id, trigger_type, trigger_id, currency, reward_atoms, wallet_grant_id
          ) VALUES (
            ${baseOrgId}::uuid, ${orgId}::uuid, 'FIRST_TOPUP', ${`trig_0011_${i}`}, 'USD', 100, ${grantId}::uuid
          )
        `;
      } else if (kind === "invoices") {
        const invoiceOrderId = fastUuidV7();
        await db`
          INSERT INTO public.payment_orders (
            id, organization_id, kind, provider, fiat_currency, fiat_amount_cents, credit_currency, credit_atoms
          ) VALUES (
            ${invoiceOrderId}::uuid, ${baseOrgId}::uuid, 'TOPUP', 'stripe', 'USD', 100, 'USD', 100
          )
        `;
        await db`
          INSERT INTO public.invoices (organization_id, payment_order_id, invoice_number, currency, amount_cents)
          VALUES (${orgId}::uuid, ${invoiceOrderId}::uuid, ${`INV-0011-${i}`}, 'USD', 100)
        `;
      } else if (kind === "usage_daily_rollups") {
        await db`
          INSERT INTO public.usage_daily_rollups (day, organization_id, model_id, customer_currency, request_count)
          VALUES ('2026-01-15', ${orgId}::uuid, ${modelId}::uuid, 'USD', 1)
        `;
      }

      await expectPgError(
        () =>
          db`UPDATE public.organizations SET settlement_currency = 'CNY' WHERE id = ${orgId}::uuid`,
        "23514",
      );
    }

    await orm.insert(platformSettings).values([
      { key: "test_0011_string_num", value: "0" },
      { key: "test_0011_string_json", value: '{"nested":true}' },
      { key: "test_0011_obj", value: { ok: true } },
    ]);
    const [strNum] = await orm
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.key, "test_0011_string_num"));
    const [strJson] = await orm
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.key, "test_0011_string_json"));
    const [objSetting] = await orm
      .select()
      .from(platformSettings)
      .where(eq(platformSettings.key, "test_0011_obj"));
    expect(strNum?.value).toBe("0");
    expect(strJson?.value).toBe('{"nested":true}');
    expect(objSetting?.value).toEqual({ ok: true });
  });

  test("checkDbReadiness and getPartitionRunwayMonths detect missing inference_request_logs partitions, and migrateDatabase tolerates managed non-public schemas", async () => {
    const [curRow] = await db<{ month: string }[]>`
      SELECT to_char(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM') AS month
    `;
    const nextMonth = addUtcMonths(curRow!.month, 1);
    const nextLogPart = `inference_request_logs_${nextMonth.replace("-", "")}`;

    await db.unsafe(
      `ALTER TABLE public.inference_request_logs DETACH PARTITION public.${nextLogPart}`,
    );
    await db.unsafe(`DROP TABLE public.${nextLogPart}`);

    expect(await getPartitionRunwayMonths(db)).toBe(0);
    const readiness = await checkDbReadiness(db);
    expect(readiness).toEqual({
      ok: false,
      schemaVersion: SCHEMA_VERSION,
      currentMonthPartitionReady: true,
      nextMonthPartitionReady: false,
    });

    expect(await prepareInferenceRequestLogsMonth(db, nextMonth)).toBe(true);
    expect(await getPartitionRunwayMonths(db)).toBe(3);
    expect((await checkDbReadiness(db)).ok).toBe(true);

    const adminDb = createDbPool(`postgres://${PG_USER}@127.0.0.1:${port}/postgres`, "migration");
    const managedDbName = "stg_v6_managed_ext_test";
    const dirtyDbName = "stg_v6_dirty_public_test";
    try {
      await adminDb.unsafe(`CREATE DATABASE ${managedDbName}`);
      await adminDb.unsafe(`CREATE DATABASE ${dirtyDbName}`);
    } finally {
      await adminDb.close({ timeout: 2 });
    }

    const managedDb = createDbPool(
      `postgres://${PG_USER}@127.0.0.1:${port}/${managedDbName}`,
      "migration",
    );
    const dirtyDb = createDbPool(
      `postgres://${PG_USER}@127.0.0.1:${port}/${dirtyDbName}`,
      "migration",
    );
    try {
      await managedDb.unsafe("CREATE SCHEMA cloudsql_admin");
      expect(await migrateDatabase(managedDb)).toBe(SCHEMA_VERSION);

      await dirtyDb.unsafe("CREATE TABLE public.preexisting_user_table (id int)");
      await expect(migrateDatabase(dirtyDb)).rejects.toThrow(
        "Refusing to initialize a nonempty database",
      );
    } finally {
      await Promise.all([managedDb.close({ timeout: 2 }), dirtyDb.close({ timeout: 2 })]);
    }
  });
});
