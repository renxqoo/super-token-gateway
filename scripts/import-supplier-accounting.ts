import { createHash } from "node:crypto";
import { supplierPollTokenEnvName } from "@gateway/plugin-engine/operations";
import {
  supplierAccountingId,
  supplierAccountingWriteSchema,
  supplierWebhookSecretEnvName,
} from "@gateway/contracts";
import { createDatabase, createSupplierAccountingRepository } from "@gateway/ledger";
import { validateBaseUrl } from "@gateway/runtime";
import { z } from "zod";

const env = process.env;
const databaseUrl = env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const apply = Bun.argv.includes("--apply");

const webhookRows = z
  .array(
    z.looseObject({
      id: supplierAccountingId,
      account_id: z.uuid(),
      channel_id: z.uuid(),
      secret_env: z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/),
    }),
  )
  .max(64)
  .parse(JSON.parse(env.CONSOLE_SUPPLIER_RECEIPT_WEBHOOKS ?? "[]"));

const pollRows = z
  .array(
    z.looseObject({
      account_id: z.uuid(),
      channel_id: z.uuid(),
      currency: z.string(),
      endpoint: z.url(),
      token_env: z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/),
    }),
  )
  .max(128)
  .parse(JSON.parse(env.WORKER_RECONCILIATION_CONNECTORS ?? "[]"));

function migratedCredential(legacyName: string) {
  return (
    "IMPORT_" + createHash("sha256").update(legacyName).digest("hex").slice(0, 20).toUpperCase()
  );
}

const entries = [
  ...webhookRows.map(({ id, account_id, channel_id, secret_env, ...settings }) => {
    const credential = migratedCredential(secret_env);
    return {
      id,
      previous: secret_env,
      next: supplierWebhookSecretEnvName(credential, id),
      write: {
        account_id,
        channel_id,
        active: true,
        expected_revision: 0,
        webhook: { ...settings, credential },
      },
    };
  }),
  ...pollRows.map(({ account_id, channel_id, currency, endpoint, token_env, ...settings }) => {
    const url = validateBaseUrl(endpoint, false);
    const credential = migratedCredential(token_env);
    const id =
      "poll-" +
      createHash("sha256")
        .update([account_id, channel_id, currency].join("/"))
        .digest("hex")
        .slice(0, 24);
    const { request_id_parameter, timeout_ms, interval_ms, max_interval_ms, ...receipt } = settings;
    return {
      id,
      previous: token_env,
      next: supplierPollTokenEnvName(credential, channel_id, url.origin),
      write: {
        account_id,
        channel_id,
        active: true,
        expected_revision: 0,
        poll: {
          currency,
          endpoint,
          credential,
          request_id_parameter,
          timeout_ms,
          interval_ms,
          max_interval_ms,
          receipt,
        },
      },
    };
  }),
];

const ids = new Set<string>();
const configurations = entries.map(({ id, previous, next, write }) => {
  if (ids.has(id)) throw new Error("Duplicate accounting connection identifier");
  ids.add(id);
  if (apply && !env[next]) throw new Error(`Provision ${next} before applying the import`);
  return { id, previous, next, write: supplierAccountingWriteSchema.parse(write) };
});
if (!apply) {
  console.log(
    JSON.stringify(
      configurations.map(({ id, previous, next }) => ({ id, previous, next })),
      null,
      2,
    ),
  );
} else {
  const db = createDatabase(databaseUrl, 2);
  const connections = createSupplierAccountingRepository(db);
  try {
    for (const { id, write } of configurations) {
      const current = (await connections.list(write.account_id)).find((item) => item.id === id);
      if (current) {
        const input = supplierAccountingWriteSchema.parse({
          account_id: current.account_id,
          channel_id: current.channel_id,
          active: current.active,
          expected_revision: 0,
          ...(current.balance && { balance: current.balance }),
          ...(current.webhook && { webhook: current.webhook }),
          ...(current.poll && { poll: current.poll }),
        });
        if (JSON.stringify(input) === JSON.stringify(write)) continue;
        throw new Error(`Connection ${id} already exists with different settings`);
      }
      const result = await connections.publish(id, write, "legacy-accounting-import");
      if (result.status !== "published")
        throw new Error(`Connection ${id} could not be imported: ${result.status}`);
    }
    console.log(JSON.stringify({ imported: configurations.length }));
  } finally {
    await db.close();
  }
}
