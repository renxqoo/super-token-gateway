import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { SSEParser } from "@gateway/ai";
import { createMockApp } from "../../apps/mock-providers/src/app.ts";
import {
  makeConfig,
  db,
  internalCall,
  seed,
  chatRequest,
  wallet,
  waitFor,
  realServer,
} from "./adversarial-billing-fixture.ts";

export function registerCancellationCases() {
  test("symptom: a freshly issued Key is rejected as expired when Gateway runs outside UTC", async () => {
    const originalTimeZone = process.env.TZ;
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    try {
      process.env.TZ = "Asia/Singapore";
      await runtime.start();
      const billingAccount = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/billing-accounts",
        {
          name: "key-expiration-timezone",
        },
      );
      expect(billingAccount.status).toBe(200);
      const issue = (expiresAt: string) =>
        internalCall(runtime.internalApp, "PUT", "/internal/v1/api-keys", {
          billing_account_id: billingAccount.data.id,
          expires_at: expiresAt,
        });
      const listModels = (key: unknown) =>
        runtime.publicApp.fetch(
          new Request("http://gateway.local/v1/models", {
            headers: { authorization: `Bearer ${String(key)}` },
          }),
        );

      const now = Date.now();
      for (const timezone of [
        "UTC",
        "Asia/Singapore",
        "Asia/Kathmandu",
        "America/St_Johns",
        "America/Los_Angeles",
        "Pacific/Kiritimati",
      ]) {
        process.env.TZ = timezone;
        for (const minutes of [-15, 15]) {
          const instant = new Date(now + minutes * 60_000).toISOString();
          const key = await issue(instant);
          expect(key.status, timezone).toBe(200);
          expect(key.data.expires_at, timezone).toBe(instant);
          const response = await listModels(key.data.key);
          expect(response.status, timezone).toBe(minutes < 0 ? 401 : 200);
          const body = await response.json();
          if (minutes < 0) expect(body).toMatchObject({ error: { code: "key_expired" } });
        }
      }
    } finally {
      if (originalTimeZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimeZone;
      await runtime.close();
    }
  });

  test("symptom: fixed input ceilings reject short text on a Key that can pay for the request", async () => {
    const mock = createMockApp("adv-ctrl");
    const mockServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: mock.app.fetch,
    });
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    try {
      await runtime.start();
      const { billingAccountId, channel, call } = await seed(runtime, mockServer.url.origin);
      const model = "adv-dynamic-reservation";
      const customer = await call("POST", "/internal/v1/prices", {
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "1", denominator: "1" },
          cached_input_tokens: { numerator: "1", denominator: "2" },
        },
        ceilings: { input_tokens: "100000", cached_input_tokens: "100000" },
      });
      const supplier = await call("POST", "/internal/v1/prices", {
        side: "SUPPLIER",
        currency: "USD",
        rates: { input_tokens: { numerator: "1", denominator: "1" } },
        ceilings: { input_tokens: "5000" },
      });
      await call("PUT", "/internal/v1/models", {
        name: model,
        operations: ["chat"],
        max_output_tokens: 50,
      });
      await call("PUT", "/internal/v1/routes", {
        model_name: model,
        channel_id: channel.id,
        upstream_model: model,
        operation_allowlist: ["chat"],
        billing_price_id: customer.id,
        cost_version_id: supplier.id,
      });
      const createKey = (name: string, limit: string) =>
        call("PUT", "/internal/v1/api-keys", {
          billing_account_id: billingAccountId,
          name,
          spend_limit_atoms: limit,
        });
      const budget = await createKey("adv-small-budget", "1000");
      const tinyBudget = await createKey("adv-tiny-budget", "1");
      const request = (key: unknown, content: unknown) =>
        runtime.publicApp.fetch(
          chatRequest(String(key), model, {
            stream: false,
            messages: [{ role: "user", content }],
          }),
        );
      for (const [index, content] of ["Hello", "é e\u0301", "界🧪".repeat(8)].entries()) {
        const short = await request(budget.key, content);
        expect(short.status, JSON.stringify(await short.json())).toBe(200);
        const [charge] = await db`
          SELECT h.held_atoms::text, c.customer_atoms::text
          FROM public.billing_holds h JOIN public.billing_charges c USING (request_id)
          WHERE h.request_id = ${short.headers.get("x-request-id")}
        `;
        expect(charge?.customer_atoms).toBe("9");
        const reserved = BigInt(charge?.held_atoms);
        expect(reserved).toBeGreaterThanOrEqual(9n);
        expect(reserved).toBeLessThan(1000n);
        for (const offset of [-1n, 0n]) {
          const key = await createKey(`adv-bound-${index}-${offset}`, String(reserved + offset));
          const response = await request(key.key, content);
          const body = await response.json();
          expect(response.status, JSON.stringify(body)).toBe(offset === 0n ? 200 : 402);
          if (offset < 0n)
            expect(body).toMatchObject({ error: { code: "key_spend_limit_exceeded" } });
        }
      }

      for (const [key, content] of [
        [budget.key, "a".repeat(2000)],
        [budget.key, "界".repeat(400)],
        [tinyBudget.key, "Hello"],
        [budget.key, [{ type: "image_url", image_url: { url: "https://example.invalid/image" } }]],
      ]) {
        const denied = await request(key, content);
        expect(denied.status).toBe(402);
        expect(await denied.json()).toMatchObject({ error: { code: "key_spend_limit_exceeded" } });
      }
    } finally {
      await runtime.close(1000);
      mockServer.stop(true);
    }
  });

  test("symptom: client cancels SSE mid-stream after consuming output -> settles via plaintext estimate with exact conservation", async () => {
    const mock = createMockApp("adv-ctrl");
    const mockServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: mock.app.fetch,
    });
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    try {
      await runtime.start();
      const { billingAccountId, key, channel, customer, supplier, call } = await seed(
        runtime,
        mockServer.url.origin,
      );
      const model = `adv-cancel-${crypto.randomUUID().slice(0, 6)}`;
      await call("PUT", "/internal/v1/models", {
        name: model,
        operations: ["chat"],
        max_output_tokens: 50,
      });
      await call("PUT", "/internal/v1/routes", {
        model_name: model,
        channel_id: channel.id,
        upstream_model: "adv-slow",
        operation_allowlist: ["chat"],
        billing_price_id: customer.id,
        cost_version_id: supplier.id,
      });
      mock.scenarios.set("adv-slow", { chunkDelayMs: 40, repeat: 20 });

      const before = await wallet(runtime, billingAccountId);
      const ac = new AbortController();
      const res = await runtime.publicApp.fetch(chatRequest(key, model), {
        signal: ac.signal,
      } as never);
      expect(res.status).toBe(200);
      const requestId = res.headers.get("x-request-id")!;
      const reader = res.body!.getReader();
      let received = "";
      for (let i = 0; i < 5; i++) {
        const step = await reader.read();
        if (step.done) break;
        received += new TextDecoder().decode(step.value);
      }
      expect(received).toContain("Hello");
      ac.abort();
      await reader.cancel().catch(() => undefined);

      await waitFor(async () => {
        const rows =
          await db`SELECT state FROM public.billing_holds WHERE request_id = ${requestId}`;
        return rows[0]?.state === "SETTLED";
      });
      expect(runtime.lifecycle.size).toBe(0);

      const during = await wallet(runtime, billingAccountId);
      const holdRow = (
        await db`SELECT held_atoms::text AS h FROM public.billing_holds WHERE request_id = ${requestId}`
      )[0]!;
      const chargeRow = (
        await db`SELECT customer_atoms::text AS c, usage FROM public.billing_charges WHERE request_id = ${requestId}`
      )[0] as { c: string; usage: { input_tokens?: string; output_tokens?: string } };
      const held = BigInt(holdRow.h as string);
      const spent = BigInt(during.spent_atoms) - BigInt(before.spent_atoms);
      expect(spent).toBe(BigInt(chargeRow.c));
      expect(Number(chargeRow.usage.input_tokens)).toBeGreaterThan(0);
      expect(Number(chargeRow.usage.output_tokens)).toBeGreaterThan(0);
      expect(Number(chargeRow.usage.output_tokens)).toBeLessThanOrEqual(50);
      expect(spent > 0n && spent <= held).toBe(true);
      expect(BigInt(during.available_atoms)).toBe(BigInt(before.available_atoms) - spent);
      expect(BigInt(during.reserved_atoms)).toBe(BigInt(before.reserved_atoms));

      const audit = await internalCall(
        runtime.internalApp,
        "GET",
        "/internal/v1/audit/conservation",
      );
      expect(audit.status).toBe(200);
      expect(audit.data.ok).toBe(true);
      expect(audit.data.unknown_holds).toBe(0);
      expect(audit.data.open_holds).toBe(0);
    } finally {
      await runtime.close();
      await mockServer.stop(true);
    }
  });

  test("symptom: strict-mode SSE cancel enters UNKNOWN and manual HTTP resolve SETTLE settles once with replay idempotency", async () => {
    const mock = createMockApp("adv-ctrl");
    const mockServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: mock.app.fetch });
    const runtime = createGatewayRuntime({
      config: makeConfig({ streamEstimatedSettlement: false }),
      db,
    });
    try {
      await runtime.start();
      const { billingAccountId, key, channel, customer, supplier, call } = await seed(
        runtime,
        mockServer.url.origin,
      );
      const model = `adv-strict-${crypto.randomUUID().slice(0, 6)}`;
      await call("PUT", "/internal/v1/models", {
        name: model,
        operations: ["chat"],
        max_output_tokens: 50,
      });
      await call("PUT", "/internal/v1/routes", {
        model_name: model,
        channel_id: channel.id,
        upstream_model: "adv-slow",
        operation_allowlist: ["chat"],
        billing_price_id: customer.id,
        cost_version_id: supplier.id,
      });
      mock.scenarios.set("adv-slow", { chunkDelayMs: 120, repeat: 20 });

      const before = await wallet(runtime, billingAccountId);
      const res = await runtime.publicApp.fetch(chatRequest(key, model));
      expect(res.status).toBe(200);
      const requestId = res.headers.get("x-request-id")!;
      const reader = res.body!.getReader();
      await reader.read();
      await reader.cancel();

      await waitFor(async () => {
        const rows =
          await db`SELECT state FROM public.billing_holds WHERE request_id = ${requestId}`;
        return rows[0]?.state === "UNKNOWN";
      });
      const resolve = await internalCall(
        runtime.internalApp,
        "POST",
        `/internal/v1/requests/${requestId}/resolve`,
        {
          action: "SETTLE",
          billing_price_id: customer.id,
          usage: { input_tokens: "10", output_tokens: "5" },
          supplier_cost_atoms: "15",
          reason: "verified-upstream-receipt",
        },
      );
      expect(resolve.status, JSON.stringify(resolve.data)).toBe(200);
      expect(resolve.data).toMatchObject({ replayed: false, state: "UNKNOWN_RESOLVED" });
      const replay = await internalCall(
        runtime.internalApp,
        "POST",
        `/internal/v1/requests/${requestId}/resolve`,
        {
          action: "RELEASE",
          reason: "double-resolve-attempt",
        },
      );
      expect(replay.data).toMatchObject({ replayed: true, state: "UNKNOWN_RESOLVED" });
      const after = await wallet(runtime, billingAccountId);
      expect(BigInt(after.spent_atoms) - BigInt(before.spent_atoms)).toBe(10n);
      expect(BigInt(after.reserved_atoms)).toBe(BigInt(before.reserved_atoms));
      const audit = await internalCall(
        runtime.internalApp,
        "GET",
        "/internal/v1/audit/conservation",
      );
      expect(audit.data).toMatchObject({ ok: true, open_holds: 0, unknown_holds: 0 });
    } finally {
      await runtime.close();
      await mockServer.stop(true);
    }
  });

  test("symptom: RELEASE on a cancelled request refunds exactly the hold and never more", async () => {
    const mock = createMockApp("adv-ctrl");
    const mockServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: mock.app.fetch });
    const runtime = createGatewayRuntime({
      config: makeConfig({ streamEstimatedSettlement: false }),
      db,
    });
    try {
      await runtime.start();
      const { billingAccountId, key, channel, customer, supplier, call } = await seed(
        runtime,
        mockServer.url.origin,
      );
      const model = `adv-rel-${crypto.randomUUID().slice(0, 6)}`;
      await call("PUT", "/internal/v1/models", {
        name: model,
        operations: ["chat"],
        max_output_tokens: 50,
      });
      await call("PUT", "/internal/v1/routes", {
        model_name: model,
        channel_id: channel.id,
        upstream_model: "adv-slow",
        operation_allowlist: ["chat"],
        billing_price_id: customer.id,
        cost_version_id: supplier.id,
      });
      mock.scenarios.set("adv-slow", { chunkDelayMs: 150, repeat: 20 });
      const before = await wallet(runtime, billingAccountId);
      const res = await runtime.publicApp.fetch(chatRequest(key, model));
      const requestId = res.headers.get("x-request-id")!;
      const reader = res.body!.getReader();
      await reader.read();
      await reader.cancel();
      await waitFor(async () => {
        const rows =
          await db`SELECT state FROM public.billing_holds WHERE request_id = ${requestId}`;
        return rows[0]?.state === "UNKNOWN";
      });
      const resolve = await internalCall(
        runtime.internalApp,
        "POST",
        `/internal/v1/requests/${requestId}/resolve`,
        {
          action: "RELEASE",
          reason: "no-output-confirmed",
        },
      );
      expect(resolve.status, JSON.stringify(resolve.data)).toBe(200);
      const after = await wallet(runtime, billingAccountId);
      expect(after).toEqual(before);
      const again = await internalCall(
        runtime.internalApp,
        "POST",
        `/internal/v1/requests/${requestId}/resolve`,
        {
          action: "SETTLE",
          usage: { input_tokens: "10", output_tokens: "5" },
          reason: "double-resolve-attack",
        },
      );
      expect(again.data).toMatchObject({ replayed: true, state: "RELEASED" });
      const after2 = await wallet(runtime, billingAccountId);
      expect(after2).toEqual(before);
    } finally {
      await runtime.close();
      await mockServer.stop(true);
    }
  });

  test.each([8, 31, 100])(
    "symptom: cancelling %i concurrent SSE requests leaks funds or settles twice",
    async (requestCount) => {
      const mock = createMockApp("adv-ctrl");
      const mockServer = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: mock.app.fetch });
      const runtime = createGatewayRuntime({ config: makeConfig({ maxInFlight: 2000 }), db });
      const publicServer = realServer(runtime);
      try {
        await runtime.start();
        const { billingAccountId, key, channel, customer, supplier, call } = await seed(
          runtime,
          mockServer.url.origin,
        );
        const model = `adv-storm-${crypto.randomUUID().slice(0, 6)}`;
        await call("PUT", "/internal/v1/models", {
          name: model,
          operations: ["chat"],
          max_output_tokens: 50,
        });
        await call("PUT", "/internal/v1/routes", {
          model_name: model,
          channel_id: channel.id,
          upstream_model: "adv-storm",
          operation_allowlist: ["chat"],
          billing_price_id: customer.id,
          cost_version_id: supplier.id,
        });
        mock.scenarios.set("adv-storm", { streamDurationMs: 6000, repeat: 30 });
        const before = await wallet(runtime, billingAccountId);
        const results = await Promise.all(
          Array.from({ length: requestCount }, async (_, index) => {
            const ac = new AbortController();
            const cancelAfter = 1 + (index % 3);
            const res = await fetch(`http://127.0.0.1:${publicServer.port}/v1/chat/completions`, {
              method: "POST",
              headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
              body: JSON.stringify({
                model,
                stream: true,
                messages: [{ role: "user", content: "attack" }],
                max_tokens: 50,
              }),
              signal: ac.signal,
            }).catch(() => null);
            if (!res || res.status !== 200)
              return {
                status: res?.status ?? 0,
                id: null as string | null,
                visible: 0,
                cancelAfter,
              };
            const id = res.headers.get("x-request-id");
            const reader = res.body!.getReader();
            const parser = new SSEParser();
            let visible = 0;
            try {
              while (visible < cancelAfter) {
                const chunk = await reader.read();
                if (chunk.done) break;
                for (const event of parser.feed(chunk.value)) {
                  if (!event.data || event.data === "[DONE]") continue;
                  if (JSON.parse(event.data).choices?.[0]?.delta?.content) visible++;
                }
              }
              return { status: 200, id, visible, cancelAfter };
            } finally {
              ac.abort();
              await reader.cancel().catch(() => undefined);
            }
          }),
        );
        expect(
          results.filter((r) => r.status !== 200 || !r.id || r.visible < r.cancelAfter),
        ).toEqual([]);
        await waitFor(async () => mock.stats.active === 0);
        expect(mock.stats.cancellations).toBe(requestCount);
        const ids = results.map((r) => r.id!);
        expect(new Set(ids).size).toBe(requestCount);
        await waitFor(
          async () =>
            (await db`SELECT count(*)::int AS n FROM public.billing_holds WHERE state = 'HELD'`)[0]!
              .n === 0,
        );
        expect(runtime.lifecycle.size).toBe(0);
        const holds = await db<
          {
            request_id: string;
            state: string;
            held: string;
            customer: string | null;
            supplier: string | null;
            input: string | null;
            debt: string | null;
            events: number;
          }[]
        >`
        SELECT h.request_id, h.state, h.held_atoms::text AS held, c.customer_atoms::text AS customer,
          c.supplier_cost_atoms::text AS supplier, c.usage->>'input_tokens' AS input, c.debt_atoms::text AS debt,
          (SELECT count(*)::int FROM public.outbox_events e WHERE e.request_id=h.request_id AND e.kind='billing.settled') AS events
        FROM public.billing_holds h LEFT JOIN public.billing_charges c USING (request_id)
        WHERE h.request_id = ANY(${ids}::uuid[])`;
        await waitFor(async () => {
          const w = await wallet(runtime, billingAccountId);
          return BigInt(w.reserved_atoms) === BigInt(before.reserved_atoms);
        }, 8000);
        expect(holds.length).toBe(requestCount);
        expect(new Set(holds.map(({ request_id }) => request_id))).toEqual(new Set(ids));
        let totalCharged = 0n;
        for (const hold of holds) {
          expect(hold).toMatchObject({ state: "SETTLED", events: 1, debt: "0" });
          const charge = BigInt(hold.customer ?? "0");
          expect(charge > 0n && charge <= BigInt(hold.held), hold.request_id).toBe(true);
          expect(hold.customer).toBe(hold.input);
          expect(hold.supplier).toBe(hold.input);
          totalCharged += charge;
        }
        const routeHealth = await internalCall(
          runtime.internalApp,
          "GET",
          "/internal/v1/health/channels",
        );
        expect(routeHealth.status).toBe(200);
        const channelHealth = (
          routeHealth.data.channels as {
            channel_id: string;
            state: string;
            consecutive_failures: number;
          }[]
        ).find((health) => health.channel_id === channel.id);
        expect(channelHealth?.state ?? "CLOSED").toBe("CLOSED");
        expect(channelHealth?.consecutive_failures ?? 0).toBe(0);
        const during = await wallet(runtime, billingAccountId);
        const spentDelta = BigInt(during.spent_atoms) - BigInt(before.spent_atoms);
        expect(BigInt(during.reserved_atoms)).toBe(BigInt(before.reserved_atoms));
        expect(spentDelta).toBe(totalCharged);
        expect(BigInt(during.available_atoms)).toBe(BigInt(before.available_atoms) - spentDelta);
        expect(BigInt(during.available_atoms) >= 0n).toBe(true);
        const audit = await internalCall(
          runtime.internalApp,
          "GET",
          "/internal/v1/audit/conservation",
        );
        expect(audit.data.ok).toBe(true);
        expect(audit.data.unknown_holds).toBe(0);
        expect(audit.data.open_holds).toBe(0);
      } finally {
        await publicServer.stop(true);
        await runtime.close();
        await mockServer.stop(true);
      }
    },
  );
}
