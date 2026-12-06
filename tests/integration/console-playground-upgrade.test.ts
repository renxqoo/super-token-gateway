import { expect, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";
import {
  CONSOLE_SCHEMA_VERSION,
  createConsoleRuntime,
  migrateConsoleDb,
} from "@gateway/console-api";
import manifest from "../../apps/console-api/src/db/migrations/manifest.json";
import { callJson, createConsoleTestHarness } from "./helpers/console-harness.ts";
import { withLedgerDb } from "./ledger-fixture.ts";

const legacyLeaseVersion = 2026120303;
const legacyLeaseChecksum = "a8fd78150740df39c72598130abcd9fb00b6f505d754c71335453cb27ea3f009";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

test.each([
  {
    state: "a default active lease",
    operations: ["chat", "responses", "messages", "gemini"],
    expired: false,
  },
  { state: "an explicitly restricted active lease", operations: ["chat"], expired: false },
  { state: "an expired lease", operations: ["chat"], expired: true },
])(
  "property: a real Playground schema upgrade preserves authorization for $state",
  ({ operations, expired }) =>
    withLedgerDb(
      async (db, databaseUrl) => {
        const h = await createConsoleTestHarness({ enableWorker: false });
        let console: ReturnType<typeof createConsoleRuntime> | undefined;
        try {
          const [orgId, ownerId, developerId, accountId, alternateId, keyId, accessToken] =
            Array.from({ length: 7 }, () => crypto.randomUUID()) as [
              string,
              string,
              string,
              string,
              string,
              string,
              string,
            ];
          const expiresAt = expired
            ? "2000-01-01T00:00:00Z"
            : new Date(Date.now() + 1_800_000).toISOString();
          const sessionExpiry = new Date(Date.now() + 1_800_000).toISOString();
          const rawKey =
            "sk_" +
            createHmac("sha256", h.consoleConfig.gatewayTokens.security!)
              .update("stg-console/playground-key/v1\0")
              .update(keyId)
              .digest("base64url");
          await db.begin(async (tx) => {
            await tx`CREATE TABLE public.console_schema_migrations (
            version integer PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
          )`;
            const migrations = new URL("../../apps/console-api/src/db/migrate.ts", import.meta.url);
            for (const migration of manifest.migrations) {
              const isLegacyLease = migration.checksum === legacyLeaseChecksum;
              if (migration.version >= legacyLeaseVersion && !isLegacyLease) continue;
              const source = await Bun.file(new URL(migration.path, migrations)).text();
              expect(digest(source)).toBe(migration.checksum);
              await tx.unsafe(source);
              await tx`INSERT INTO public.console_schema_migrations (version, checksum)
              VALUES (${isLegacyLease ? legacyLeaseVersion : migration.version}, ${migration.checksum})`;
            }
            await tx`INSERT INTO public.users (id, email, display_name, password_hash) VALUES
            (${ownerId}, 'legacy-owner@example.test', 'Owner', 'fixture'),
            (${developerId}, 'legacy-developer@example.test', 'Developer', 'fixture')`;
            await tx`INSERT INTO public.sessions
            (id, user_id, token_hash, refresh_token_hash, expires_at, refresh_expires_at)
            VALUES (${crypto.randomUUID()}, ${developerId}, ${digest(accessToken)},
              ${digest(crypto.randomUUID())}, ${sessionExpiry}, ${sessionExpiry})`;
            await tx`INSERT INTO public.organizations (id, slug, name, kind, owner_user_id)
            VALUES (${orgId}, 'legacy-playground', 'Legacy Playground', 'ENTERPRISE', ${ownerId})`;
            await tx`INSERT INTO public.org_members (org_id, user_id, role) VALUES
            (${orgId}, ${ownerId}, 'OWNER'), (${orgId}, ${developerId}, 'DEVELOPER')`;
            await tx`INSERT INTO public.billing_accounts (id, org_id, gateway_billing_account_id, name,
              gateway_synced, sync_status, synced_revision, developer_max_active_keys, developer_key_spend_limit_atoms)
            VALUES (${accountId}, ${orgId}, ${accountId}, 'Existing', true, 'SYNCED', 1, 1, 123),
              (${alternateId}, ${orgId}, ${alternateId}, 'Other', false, 'PENDING', 0, 1, 123)`;
            await tx`INSERT INTO public.api_key_records (id, billing_account_id, created_by, name,
              key_prefix, operations, spend_limit_atoms, expires_at, playground_key_digest, synced_revision, sync_status)
            VALUES (${keyId}, ${accountId}, ${developerId}, 'Existing Playground Key',
              ${rawKey.slice(0, 12)}, ${operations}::text[], 123, ${expiresAt}, ${digest(rawKey)}, 1, 'SYNCED')`;
          });
          expect(
            await h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
              id: accountId,
              name: "Existing",
              source_revision: 1,
            }),
          ).toMatchObject({ status: 200 });
          expect(
            await h.gatewayInternalApi("PUT", "/internal/v1/api-keys", {
              id: keyId,
              billing_account_id: accountId,
              name: "Existing Playground Key",
              raw_key: rawKey,
              operations,
              expires_at: expiresAt,
              spend_limit_atoms: "123",
              source_revision: 1,
            }),
          ).toMatchObject({ status: 200 });

          expect(await migrateConsoleDb(db)).toBe(CONSOLE_SCHEMA_VERSION);
          const readKeys = () => db`
          SELECT id, billing_account_id, enabled, operations, expires_at, spend_limit_atoms::text, synced_revision
          FROM public.api_key_records WHERE created_by = ${developerId} ORDER BY id`;
          const original = {
            id: keyId,
            billing_account_id: accountId,
            enabled: true,
            operations,
            expires_at: new Date(expiresAt),
            spend_limit_atoms: "123",
            synced_revision: 1,
          };
          expect(await readKeys()).toEqual([original]);
          const runtime = createConsoleRuntime({ config: { ...h.consoleConfig, databaseUrl }, db });
          console = runtime;
          await runtime.start();
          using server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            fetch: (request, origin) =>
              runtime.fetchClient(request, origin.requestIP(request)?.address),
          });
          const root = (id: string) => `/api/v1/billing-accounts/${id}`;
          const call = (method: string, path: string, body?: unknown) =>
            callJson(server.url.origin, method, path, accessToken, body);
          const bodies = {
            chat: { messages: [{ role: "user", content: "hello" }] },
            responses: { input: "hello" },
            images: { prompt: "fixture" },
          };
          const invoke = (id: string, protocol: keyof typeof bodies, explicit?: string) =>
            call("POST", `${root(id)}/playground/invoke`, {
              protocol,
              model: "missing-in-upgrade-fixture",
              body: bodies[protocol],
              ...(explicit ? { api_key: explicit } : {}),
            });
          const admitted = { status: 404, data: { error: { code: "model_not_found" } } };
          const denied = (code: string) => ({ status: 403, data: { error: { code } } });
          if (expired) {
            expect(await invoke(accountId, "images")).toMatchObject(admitted);
            const keys = await readKeys();
            expect(keys).toHaveLength(2);
            expect(keys.find((key: { id: string }) => key.id === keyId)).toEqual(original);
            expect(keys.find((key: { id: string }) => key.id !== keyId)).toMatchObject({
              enabled: true,
              operations: expect.arrayContaining(["chat", "images"]),
              spend_limit_atoms: "123",
              billing_account_id: accountId,
            });
            expect(await invoke(accountId, "images")).toMatchObject(admitted);
            expect(await readKeys()).toEqual(keys);
          } else {
            expect(await invoke(accountId, "chat")).toMatchObject(admitted);
            expect(await invoke(accountId, "responses")).toMatchObject(
              operations.some((operation) => operation === "responses")
                ? admitted
                : denied("operation_not_allowed"),
            );
            expect(await invoke(accountId, "images")).toMatchObject(
              denied("operation_not_allowed"),
            );
            expect(await invoke(accountId, "chat", rawKey)).toMatchObject(admitted);
            expect(await invoke(alternateId, "chat", rawKey)).toMatchObject(
              denied("billing_account_not_allowed"),
            );
            expect(await readKeys()).toEqual([original]);
            expect(
              await call("POST", `${root(accountId)}/api-keys`, { name: "another active key" }),
            ).toMatchObject(denied("key_limit_exceeded"));
            expect(
              await call("PATCH", `${root(accountId)}/api-keys/${keyId}`, { enabled: false }),
            ).toMatchObject({ status: 200 });
            expect(await invoke(accountId, "chat")).toMatchObject(denied("forbidden"));
            expect(await readKeys()).toEqual([{ ...original, enabled: false, synced_revision: 2 }]);
            expect(
              await h.gwDb`SELECT id, billing_account_id, enabled, operations FROM public.api_keys
            WHERE billing_account_id = ${accountId}`,
            ).toEqual([{ id: keyId, billing_account_id: accountId, enabled: false, operations }]);
          }
          if (expired) {
            expect(
              await call("POST", `${root(accountId)}/api-keys`, { name: "another active key" }),
            ).toMatchObject(denied("key_limit_exceeded"));
          }
        } finally {
          await console?.close();
          await h.close();
        }
      },
      async () => {},
    ),
);
