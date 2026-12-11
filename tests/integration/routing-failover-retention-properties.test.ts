import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

const customerFees = [8, 4, 17, 9];
const supplierFees = [3, 7, 11, 23];
const fee = (amount: number) => ({
  basis: "REQUEST_COMPLETION" as const,
  rates: { requests: { numerator: String(amount), denominator: "1" } },
  ceilings: { requests: "1" },
});

type Attempt = {
  attempt_id: string;
  channel_id: string;
  state: string;
  account_id: string;
  held_atoms: string;
};
type Dispatch = {
  request_id: string;
  expires_at: Date;
  held_atoms: string;
  supplier_holds: Attempt[];
  observedAt: number;
};

test.each([
  { limit: 4, timeouts: [1500, 8000, 1500, 180_000], uncertain: -1 },
  { limit: 4, timeouts: [1500, 160_000, 90_000, 45_000], uncertain: 1 },
  { limit: 3, timeouts: [1500, 8000, 1500, 180_000], uncertain: -1 },
])(
  "symptom: repeated route switching loses the active reservation or bills a previous attempt (limit $limit, ambiguous $uncertain)",
  async ({ limit, timeouts, uncertain }) => {
    const upstreams = timeouts.map((_, index) => fakeUpstream(`switch-${index}`));
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const fixture = await setup(runtime, upstreams, {
        priority: [40, 30, 20, 10],
        maxAttempts: limit,
        supplierPrices: supplierFees.map(fee),
      });
      const configured = await internalCall(runtime.internalApp, "PUT", "/internal/v1/models", {
        name: fixture.model,
        operations: ["chat"],
        routing_strategy: "ROUND_ROBIN",
        max_output_tokens: 64,
        adaptive_routing: {
          operations: ["chat"],
          mode: "observe",
          execution_policy: "route",
          first_content_target_ms: 1500,
          fallback_margin_policy: { default_mode: "availability_first" },
        },
      });
      expect(configured.status, JSON.stringify(configured.data)).toBe(200);
      const dispatches: { index: number; row: Dispatch | undefined }[] = [];
      const channelIds = fixture.channels.map(({ id }) => String(id));
      const customerPriceIds: string[] = [];
      for (const [index, channelId] of channelIds.entries()) {
        const price = await internalCall(runtime.internalApp, "POST", "/internal/v1/prices", {
          side: "CUSTOMER",
          currency: "USD",
          ...fee(customerFees[index]!),
        });
        expect(price.status).toBe(201);
        customerPriceIds.push(String(price.data.id));
        const route = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
          id: fixture.routes[index]!.id,
          model_name: fixture.model,
          channel_id: channelId,
          upstream_model: "m",
          operation_allowlist: ["chat"],
          billing_price_id: price.data.id,
          cost_version_id: fixture.supplierPrices[index]!.id,
          priority: 40 - 10 * index,
          retry_policy: {
            max_attempts: limit,
            first_content_timeout_ms: timeouts[index],
            retry_on_ambiguous: true,
          },
          ...(index === uncertain
            ? { adapter_overrides: { reconciliation_evidence_required: true } }
            : {}),
        });
        expect(route.status, JSON.stringify(route.data)).toBe(200);
        upstreams[index]!.set({
          async respond() {
            const observedAt = Date.now();
            const [row] = await db<Omit<Dispatch, "observedAt">[]>`
            SELECT request_id, expires_at, held_atoms::text, supplier_holds FROM public.billing_holds
            WHERE billing_account_id = ${fixture.billingAccountId} AND state = 'HELD'
          `;
            dispatches.push({ index, row: row && { ...row, observedAt } });
            if (index < 3)
              return Response.json({ error: { message: "Try another route" } }, { status: 503 });
            return Response.json({
              id: "completed-fourth",
              object: "chat.completion",
              model: "m",
              choices: [
                {
                  index: 0,
                  message: { role: "assistant", content: "fourth route" },
                  finish_reason: "stop",
                },
              ],
              usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
            });
          },
        });
      }
      const idempotencyKey = crypto.randomUUID();
      const submit = () =>
        runtime.fetchPublic(
          new Request("http://gateway.local/v1/chat/completions", {
            method: "POST",
            headers: {
              authorization: `Bearer ${fixture.key}`,
              "content-type": "application/json",
              "idempotency-key": idempotencyKey,
            },
            body: JSON.stringify({
              model: fixture.model,
              messages: [{ role: "user", content: "Check the fourth route." }],
            }),
          }),
        );
      const response = await submit();
      const body = await response.json();
      const requestId = response.headers.get("x-request-id")!;
      expect(requestId).toBeTruthy();
      const success = limit === 4;
      expect(response.status, JSON.stringify(body)).toBe(success ? 200 : 502);
      if (success)
        expect(body).toMatchObject({ choices: [{ message: { content: "fourth route" } }] });
      else expect(body).toMatchObject({ error: { code: "upstream_error" } });
      const order = timeouts.slice(0, limit).map((_, index) => index);
      const previousState = (index: number) => (index === uncertain ? "UNKNOWN" : "RELEASED");
      expect(dispatches.map(({ index }) => index)).toEqual(order);
      let previousDeadline = 0;
      const ids: string[] = [];
      for (const { index, row } of dispatches) {
        expect(row?.request_id).toBe(requestId);
        const expires = row!.expires_at.getTime();
        expect(expires).toBeGreaterThanOrEqual(previousDeadline);
        expect(expires - row!.observedAt).toBeGreaterThanOrEqual(timeouts[index]!);
        previousDeadline = expires;
        expect(BigInt(row!.held_atoms)).toBeGreaterThanOrEqual(BigInt(customerFees[index]!));
        expect(
          row!.supplier_holds.map(({ channel_id, state, held_atoms }) => [
            channel_id,
            state,
            held_atoms,
          ]),
        ).toEqual(
          order
            .slice(0, index + 1)
            .map((at) => [
              channelIds[at]!,
              at === index ? "HELD" : previousState(at),
              String(supplierFees[at]),
            ]),
        );
        ids.push(row!.supplier_holds[index]!.attempt_id);
      }
      expect(new Set(ids).size).toBe(limit);
      const accountId = dispatches[0]!.row!.supplier_holds[0]!.account_id;
      const billing = await runtime.queries.getRequestBilling(requestId);
      expect(billing.hold?.state).toBe(success ? "SETTLED" : "RELEASED");
      expect(billing.hold?.supplierHolds).toMatchObject(
        order.map((index) => ({
          attempt_id: ids[index],
          channel_id: channelIds[index],
          state: index === 3 ? "SETTLED" : previousState(index),
        })),
      );
      if (success) {
        expect(billing.charge).toMatchObject({
          selectedAttemptId: ids[3],
          channelId: channelIds[3],
          billingPriceId: customerPriceIds[3],
          costVersionId: String(fixture.supplierPrices[3]!.id),
          customerAtoms: "9",
          supplierCostAtoms: "23",
        });
      } else {
        expect(billing.charge).toBeNull();
      }
      expect(await fixture.wallet()).toMatchObject({
        reserved_atoms: "0",
        spent_atoms: success ? "9" : "0",
      });
      expect(await runtime.ledger.getSupplierBalance(accountId, "USD")).toMatchObject({
        reserved_atoms: uncertain >= 0 ? String(supplierFees[uncertain]) : "0",
        spent_atoms: success ? "23" : "0",
      });
      const replay = await submit();
      expect(replay.status).toBe(409);
      expect(await replay.json()).toMatchObject({ error: { code: "idempotency_replayed" } });
      expect(replay.headers.get("x-request-id")).toBe(requestId);
      expect(upstreams.map((upstream) => upstream.calls())).toEqual(
        timeouts.map((_, i) => Number(i < limit)),
      );
      expect(await fixture.charges()).toEqual(
        success ? { n: 1, u: 1, atoms: "9" } : { n: 0, u: 0, atoms: "0" },
      );
      if (uncertain >= 0) {
        expect(await fixture.audit()).toMatchObject({
          ok: true,
          reservation_mismatches: 0,
          open_holds: 0,
          unknown_holds: 0,
        });
        expect(
          await runtime.ledger.resolveSupplierAttempt({
            request_id: requestId,
            attempt_id: ids[uncertain]!,
            action: "RELEASE",
            evidence_ref: "failed-attempt-receipt",
            reason: "No provider usage",
            actor: "fixture",
          }),
        ).toMatchObject({ ok: true, state: "RELEASED" });
        expect(await runtime.ledger.getSupplierBalance(accountId, "USD")).toMatchObject({
          reserved_atoms: "0",
          spent_atoms: "23",
        });
      }
      expect(await fixture.audit()).toMatchObject({ ok: true, open_holds: 0, unknown_holds: 0 });
    } finally {
      await runtime.close();
      await Promise.all(upstreams.map((server) => server.server.stop(true)));
    }
  },
);
