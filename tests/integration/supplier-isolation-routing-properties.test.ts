import { test, expect } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  makeConfig,
  fakeUpstream,
  setup,
  internalCall,
  registerRoutingFixture,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();
test("independent Gateway sees exact overrun threshold and dispatches once to the funded supplier", async () => {
  const high = fakeUpstream("audit-primary"),
    low = fakeUpstream("audit-backup");
  const admin = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  const replica = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
  try {
    await admin.start();
    const f = await setup(admin, [high, low], { priority: [90, 5], maxAttempts: 1 });
    const adminRequest = async (method: string, path: string, body: unknown) => {
      const reply = await internalCall(admin.internalApp, method, path, body);
      expect(reply.status, JSON.stringify(reply.data)).toBe(200);
      return reply.data;
    };
    const backup = await adminRequest("PUT", "/internal/v1/upstream-accounts", {
      name: "audit-backup-account",
    });
    await adminRequest("POST", `/internal/v1/upstream-accounts/${backup.id}/recharges`, {
      currency: "USD",
      external_ref: "audit-fund",
      amount_atoms: "10000",
    });
    await adminRequest("PUT", "/internal/v1/channels", {
      id: f.channels[1]!.id,
      account_id: backup.id,
      kind: "openai",
      name: f.channels[1]!.name,
      base_url: `${low.url}/openai`,
      rpm: 10000,
      concurrency: 100,
      api_key: "fixture",
    });
    const key = await adminRequest("PUT", "/internal/v1/api-keys", {
      name: "replica",
      billing_account_id: f.billingAccountId,
    });
    await replica.start();
    const primary = f.channels[0]!;
    const sku = f.supplierPrices[0]!;

    for (const held of [3, 11]) {
      for (const offset of [-1, 0, 1]) {
        const existing = admin.snapshot.get().accounts.get(String(primary.account_id));
        if (existing?.state === "RECONCILE_REQUIRED") {
          await adminRequest("PUT", "/internal/v1/upstream-accounts", {
            id: primary.account_id,
            name: existing.name,
            state: "ACTIVE",
            expected_state: "RECONCILE_REQUIRED",
          });
        }
        await replica.snapshot.load();
        const before = replica.snapshot.get().epoch;
        const request = crypto.randomUUID(),
          attempt = crypto.randomUUID(),
          cost = held + offset;
        expect(
          await admin.ledger.acquireHold({
            request_id: request,
            attempt_id: attempt,
            billing_account_id: f.billingAccountId,
            currency: "USD",
            operation: "chat",
            model: f.model,
            idempotency_key: null,
            fingerprint: request,
            customer_atoms: String(cost),
            supplier_channel_id: String(primary.id),
            supplier_account_id: String(primary.account_id),
            supplier_currency: "USD",
            supplier_atoms: String(held),
            expires_at: new Date(Date.now() + 60000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
        const terminal = {
          request_id: request,
          selected_attempt_id: attempt,
          channel_id: String(primary.id),
          billing_price_id: String(f.customer.id),
          cost_version_id: String(sku.id),
          usage: { input_tokens: String(cost), output_tokens: "0" },
          billing_pricing: {
            currency: "USD",
            rates: { input_tokens: { numerator: "1", denominator: "1" } },
          },
          billing_basis: "PROVIDER_USAGE" as const,
          supplier_pricing: {
            currency: "USD",
            rates: { input_tokens: { numerator: "1", denominator: "1" } },
          },
          supplier_currency: "USD",
        };
        expect(await admin.ledger.commitTerminal(terminal)).toMatchObject({
          ok: true,
          supplier_cost_atoms: String(cost),
        });
        expect(await admin.ledger.commitTerminal(terminal)).toMatchObject({
          ok: true,
          replayed: true,
        });
        await replica.snapshot.load();
        await admin.snapshot.load();
        expect(replica.snapshot.get().epoch - before).toBe(offset > 0 ? 1 : 0);
        const prev = [high.calls(), low.calls()];
        const r = await replica.fetchPublic(
          new Request("http://gateway.local/v1/chat/completions", {
            method: "POST",
            headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
            body: JSON.stringify({
              model: f.model,
              messages: [{ role: "user", content: "hi" }],
              max_tokens: 20,
            }),
          }),
        );
        expect(r.status, await r.clone().text()).toBe(200);
        await r.arrayBuffer();
        const selectedIndex = offset > 0 ? 1 : 0;
        expect([high.calls() - prev[0]!, low.calls() - prev[1]!]).toEqual(
          selectedIndex ? [0, 1] : [1, 0],
        );
        expect(r.headers.get("x-gateway-channel")).toBe(String(f.channels[selectedIndex]!.name));
        const rows =
          await db`SELECT channel_id::text AS id, customer_atoms::text AS customer,supplier_cost_atoms::text AS supplier FROM public.billing_charges WHERE request_id=${r.headers.get("x-request-id")}`;
        expect([...rows]).toEqual([
          { id: String(f.channels[selectedIndex]!.id), customer: "15", supplier: "15" },
        ]);
      }
    }
  } finally {
    await Promise.all([
      replica.close(),
      admin.close(),
      high.server.stop(true),
      low.server.stop(true),
    ]);
  }
});
