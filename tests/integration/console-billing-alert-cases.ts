import { expect, test } from "bun:test";
import { createConsoleRuntime } from "@gateway/console-api";
import {
  createTeamBillingAccount,
  h,
  adminAccess,
  customerAccess,
  eurBillingAccountId,
} from "./console-billing-fixture.ts";

export function registerAlertCases() {
  test.each([1, 3])(
    "an ingested alert recovers without another event after %i failed wallet reads",
    async (failures) => {
      const retryAccountId = await createTeamBillingAccount(
        "Alert Retry " + failures,
        "alert-retry-" + failures,
        "EUR",
      );
      const funded = await h.adminApi(
        "POST",
        "/admin/v1/finance/billing-accounts/" + retryAccountId + "/topups",
        adminAccess,
        { external_ref: "alert-retry-seed", amount_atoms: "1" },
      );
      expect(funded.status).toBe(200);
      const rule = await h.clientApi<{ id: string }>(
        "POST",
        `/api/v1/billing-accounts/${retryAccountId}/alerts`,
        customerAccess,
        { kind: "LOW_BALANCE", threshold_atoms: "99999999999999999999999999999999999999" },
      );
      expect(rule.status).toBe(201);
      const event = {
        event_id: crypto.randomUUID(),
        kind: "billing.settled",
        billing_account_id: retryAccountId,
        payload: { currency: "EUR" },
      };
      let failedReads = 0;
      const obsolete = await h.adminApi("POST", "/internal/outbox/events", h.outboxToken, {
        events: [
          {
            event_id: crypto.randomUUID(),
            kind: "billing.settled",
            project_id: retryAccountId,
          },
        ],
      });
      expect(obsolete.status).toBe(400);
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (
          init?.method === "GET" &&
          new URL(url).pathname === `/internal/v1/wallets/${retryAccountId}`
        ) {
          failedReads++;
          return new Response("temporarily unavailable", { status: 503 });
        }
        return forward();
      });
      try {
        const push = await h.adminApi("POST", "/internal/outbox/events", h.outboxToken, {
          events: [event],
        });
        expect(push.data).toMatchObject({ ingested: 1 });
        for (let attempt = 1; attempt <= failures; attempt++) {
          await h.conDb`UPDATE public.alert_eval_queue SET next_attempt_at = now() - interval '1 second' WHERE billing_account_id = ${retryAccountId}`;
          expect(await h.consoleRuntime.flushAlertsOnce()).toBe(0);
          expect(failedReads).toBe(attempt);
        }
      } finally {
        h.setGatewayInterceptor(null);
      }
      await h.conDb`UPDATE public.alert_eval_queue SET next_attempt_at = now() - interval '1 second' WHERE billing_account_id = ${retryAccountId}`;
      expect(await h.consoleRuntime.flushAlertsOnce()).toBe(1);
      expect(await h.consoleRuntime.flushAlertsOnce()).toBe(0);
    },
  );

  test.each([
    [503, 200, "DELIVERED"],
    [302, 200, "DELIVERED"],
    [200, 302, "FAILED"],
    [503, 302, "FAILED"],
    [200, 503, "PENDING"],
    [302, 503, "PENDING"],
  ] as const)(
    "late webhook status %d cannot overwrite the newer %d (%s)",
    async (oldStatus, currentStatus, expected) => {
      const account = await createTeamBillingAccount(
        "Alert ordering",
        `alert-order-${oldStatus}-${currentStatus}`,
        "EUR",
      );
      const rule = await h.clientApi<{ id: string }>(
        "POST",
        `/api/v1/billing-accounts/${account}/alerts`,
        customerAccess,
        { kind: "DAILY_SPEND", threshold_atoms: "1", webhook_url: h.webhookUrl },
      );
      expect(rule.status).toBe(201);
      const push = await h.adminApi("POST", "/internal/outbox/events", h.outboxToken, {
        events: [
          {
            event_id: crypto.randomUUID(),
            kind: "billing.settled",
            billing_account_id: account,
            payload: { currency: "EUR", customer_atoms: "1", model: "bill-gpt", operation: "chat" },
          },
        ],
      });
      expect(push.data).toMatchObject({ ingested: 1 });
      expect(await h.consoleRuntime.flushAlertsOnce()).toBe(1);

      const started = Promise.withResolvers<void>();
      const firstResponse = Promise.withResolvers<Response>();
      const runtime = createConsoleRuntime({
        config: h.consoleConfig,
        db: h.conDb,
        alertFetch: async () => {
          started.resolve();
          return firstResponse.promise;
        },
      });
      const first = runtime.deliverAlertWebhooksOnce();
      try {
        await Promise.race([started.promise, first]);
        await h.conDb`UPDATE public.alert_deliveries SET next_attempt_at = now() - interval '1 second' WHERE rule_id = ${rule.data.id}`;
        h.setWebhookStatus(currentStatus);
        const second = await h.consoleRuntime.deliverAlertWebhooksOnce();
        expect(second.delivered).toBe(expected === "DELIVERED" ? 1 : 0);
        expect(second.failed).toBe(expected === "FAILED" ? 1 : 0);
      } finally {
        h.setWebhookStatus(200);
        firstResponse.resolve(new Response(null, { status: oldStatus }));
        await first;
      }
      const [delivery] =
        await h.conDb`SELECT status, attempts, last_http_status FROM public.alert_deliveries WHERE rule_id = ${rule.data.id}`;
      expect(delivery).toEqual({ status: expected, attempts: 2, last_http_status: currentStatus });
    },
  );

  test.each([
    { balance: "10000", threshold: "5", snapshot: "0", triggered: false },
    { balance: "4", threshold: "5", snapshot: "6", triggered: true },
    { balance: "5", threshold: "5", snapshot: "6", triggered: true },
    { balance: "6", threshold: "5", snapshot: "4", triggered: false },
    {
      balance: "9007199254740992",
      threshold: "9007199254740993",
      snapshot: "9007199254740994",
      triggered: true,
    },
    {
      balance: "9007199254740993",
      threshold: "9007199254740993",
      snapshot: "9007199254740994",
      triggered: true,
    },
    {
      balance: "9007199254740993",
      threshold: "9007199254740992",
      snapshot: "9007199254740991",
      triggered: false,
    },
  ])(
    "low-balance alerts use current $balance at threshold $threshold despite snapshot $snapshot",
    async ({ balance, threshold, snapshot, triggered }) => {
      const id = await createTeamBillingAccount(
        "Wallet Snapshot Recovery",
        `wallet-${balance}-${threshold}`,
      );
      const wallet = await h.adminApi(
        "POST",
        `/admin/v1/finance/billing-accounts/${id}/topups`,
        adminAccess,
        {
          external_ref: "alert-wallet-current",
          amount_atoms: balance,
        },
      );
      expect(wallet).toMatchObject({ status: 200, data: { available_atoms: balance } });
      const path = `/api/v1/billing-accounts/${id}/alerts`;
      const rule = await h.clientApi<{ id: string }>("POST", path, customerAccess, {
        kind: "LOW_BALANCE",
        threshold_atoms: threshold,
      });
      expect(rule.status).toBe(201);
      const event = await h.adminApi("POST", "/internal/outbox/events", h.outboxToken, {
        events: [
          {
            event_id: crypto.randomUUID(),
            kind: "billing.settled",
            billing_account_id: id,
            payload: { currency: "USD", wallet_available_atoms: snapshot },
          },
        ],
      });
      expect(event).toMatchObject({ status: 200, data: { ingested: 1 } });
      expect(await h.consoleRuntime.flushAlertsOnce()).toBe(triggered ? 1 : 0);
      const alerts = await h.clientApi<{ recent_deliveries: unknown[] }>(
        "GET",
        path,
        customerAccess,
      );
      expect(alerts.status).toBe(200);
      expect(alerts.data.recent_deliveries).toHaveLength(triggered ? 1 : 0);
      if (triggered)
        expect(alerts.data.recent_deliveries[0]).toMatchObject({
          ruleId: rule.data.id,
          payload: {
            kind: "LOW_BALANCE",
            billing_account_id: id,
            available_atoms: balance,
            threshold_atoms: threshold,
            currency: "USD",
          },
        });
    },
  );

  test.each([
    { amounts: ["7"], wallet: "6", triggered: false },
    { amounts: ["7"], wallet: "4", triggered: true },
    { amounts: ["7", "19", "3"], wallet: "6", triggered: false },
    { amounts: ["7", "19", "3"], wallet: "4", triggered: true },
  ])(
    "outbox acknowledges durable amounts $amounts before alert evaluation at wallet $wallet",
    async ({ amounts, wallet, triggered }) => {
      const id = await createTeamBillingAccount(
        "Deferred Alert Evaluation",
        `deferred-alert-${amounts.length}-${wallet}`,
      );
      const path = `/api/v1/billing-accounts/${id}/alerts`;
      const rule = await h.clientApi<{ id: string }>("POST", path, customerAccess, {
        kind: "LOW_BALANCE",
        threshold_atoms: "5",
      });
      expect(rule.status).toBe(201);
      const events = amounts.map((amount) => ({
        event_id: crypto.randomUUID(),
        kind: "billing.settled",
        billing_account_id: id,
        payload: { currency: "USD", customer_atoms: amount },
      }));
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (init?.method === "GET" && new URL(url).pathname === `/internal/v1/wallets/${id}`) {
          entered.resolve();
          await release.promise;
          return Response.json({ available_atoms: wallet });
        }
        return forward();
      });
      const push = h.adminApi("POST", "/internal/outbox/events", h.outboxToken, { events });
      let evaluation: Promise<number> | undefined;
      try {
        const ack = await Promise.race([push, Bun.sleep(500).then(() => null)]);
        expect(ack).toMatchObject({ status: 200, data: { ingested: events.length } });
        evaluation = h.consoleRuntime.flushAlertsOnce();
        expect(
          await Promise.race([entered.promise.then(() => true), evaluation.then(() => false)]),
        ).toBe(true);
        const persisted = await h.conDb`SELECT event_id::text AS id, customer_atoms::text AS amount
          FROM public.usage_events WHERE billing_account_id = ${id} ORDER BY customer_atoms`;
        expect(persisted).toEqual(
          events
            .map((event) => ({ id: event.event_id, amount: event.payload.customer_atoms }))
            .sort((left, right) => Number(left.amount) - Number(right.amount)),
        );
        const deliveries = () =>
          h.conDb`SELECT status, rule_id AS rule FROM public.alert_deliveries WHERE billing_account_id = ${id}`;
        expect(await deliveries()).toEqual([]);
        release.resolve();
        expect(await evaluation).toBe(triggered ? 1 : 0);
        expect(await deliveries()).toEqual(
          triggered ? [{ status: "RECORDED", rule: rule.data.id }] : [],
        );
      } finally {
        release.resolve();
        await Promise.allSettled([push, evaluation]);
        h.setGatewayInterceptor(null);
      }
    },
  );

  test.each([0, 1, 2, 3, 4])(
    "shutdown during delivery after %i previous attempts preserves its remaining budget",
    async (previous) => {
      const rule = await h.clientApi<{ id: string }>(
        "POST",
        `/api/v1/billing-accounts/${eurBillingAccountId}/alerts`,
        customerAccess,
        { kind: "DAILY_SPEND", threshold_atoms: "1", webhook_url: h.webhookUrl },
      );
      expect(rule.status).toBe(201);
      const deliveryId = crypto.randomUUID();
      await h.conDb`
    INSERT INTO public.alert_deliveries (id, rule_id, billing_account_id, status, webhook_url, attempts, payload)
    VALUES (${deliveryId}, ${rule.data.id}, ${eurBillingAccountId}, 'PENDING', ${h.webhookUrl}, ${previous},
      jsonb_build_object('billing_account_id', ${eurBillingAccountId}::uuid, 'currency', 'EUR'))
  `;
      const started = Promise.withResolvers<void>();
      const runtime = createConsoleRuntime({
        config: { ...h.consoleConfig, alertEvaluationIntervalMs: 0, alertDeliveryIntervalMs: 10 },
        db: h.conDb,
        alertFetch: async (_input, init) => {
          if (new Headers(init?.headers).get("x-stg-alert-delivery-id") !== deliveryId)
            throw new Error("Unexpected delivery selected by test runtime");
          const request = Promise.withResolvers<Response>();
          const signal = init!.signal!;
          signal.addEventListener("abort", () => request.reject(signal.reason), { once: true });
          started.resolve();
          return request.promise;
        },
      });
      try {
        await runtime.start();
        expect(
          await Promise.race([started.promise.then(() => true), Bun.sleep(1000).then(() => false)]),
        ).toBe(true);
        const [inFlight] =
          await h.conDb`SELECT attempts FROM public.alert_deliveries WHERE id = ${deliveryId}`;
        expect(inFlight?.attempts).toBe(previous + 1);
      } finally {
        await runtime.close();
      }
      const [restored] = await h.conDb`SELECT status, attempts, next_attempt_at <= now() AS eligible
      FROM public.alert_deliveries WHERE id = ${deliveryId}`;
      expect(restored).toEqual({ status: "PENDING", attempts: previous, eligible: true });
      expect((await h.consoleRuntime.deliverAlertWebhooksOnce()).delivered).toBe(1);
      expect((await h.consoleRuntime.deliverAlertWebhooksOnce()).delivered).toBe(0);
      const [delivery] =
        await h.conDb`SELECT status, attempts FROM public.alert_deliveries WHERE id = ${deliveryId}`;
      expect(delivery).toEqual({ status: "DELIVERED", attempts: previous + 1 });
      const successful = h.webhookDeliveries.filter((item) => item.deliveryId === deliveryId);
      expect(successful).toHaveLength(1);
      const [sent] = successful;
      expect(sent?.body).toMatchObject({
        billing_account_id: eurBillingAccountId,
        currency: "EUR",
      });
      expect(sent?.body).not.toHaveProperty("project_id");
    },
  );
}
