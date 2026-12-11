import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { createConsoleRuntime, loadConsoleConfigFromEnv } from "@gateway/console-api";
import { createSupplierAccountingRepository, createSupplierReceiptInbox } from "@gateway/ledger";
import { supplierAccountingWriteSchema } from "@gateway/contracts";
import { createGatewayRuntime } from "@gateway/gateway";
import { localConsoleTokenEnvironment } from "../../scripts/local-internal-auth.ts";
import { makeConfig, OPERATOR_TOKEN } from "./gateway-fixture.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const secret = "supplier-webhook-test-secret-0123456789012345";
const otherSecret = "other-supplier-test-secret-0123456789012345";
const providerId = "supplier-attempt-17";
const event = {
  ref: "supplier-charge-35",
  request: providerId,
  state: "billed",
  currency: "USD",
  amount: "0.000000000000000019",
};

async function withWebhook(
  run: (fixture: {
    send(
      body?: typeof event,
      options?: { signedBody?: typeof event; timestamp?: string; otherSource?: boolean },
    ): Promise<Response>;
    sendOpenBody(): Promise<Response>;
    markUnknown(): Promise<unknown>;
    settleWithoutReceipt(): Promise<unknown>;
    markOtherUnknown(): Promise<unknown>;
    addAmbiguousAttempt(): Promise<unknown>;
    claimAndSubmitPoll(disableBeforeResponse?: boolean, cost?: string): Promise<unknown>;
    notificationState(): Promise<unknown>;
    transferChannel(): Promise<void>;
    supplierSpent(): Promise<string>;
    customerReserved(): Promise<string | undefined>;
    importInbox(): Promise<void>;
    expireMatching(): Promise<unknown>;
    target: { request_id: string; attempt_id: string };
    decide(action: object, ownAccount?: boolean): Promise<Response>;
    upload(ownAccount?: boolean): Promise<Response>;
    review(ownAccount?: boolean, state?: "REVIEW" | "ARCHIVED"): Promise<unknown>;
    process(): Promise<{ receipts: number; waivers: number }>;
  }) => Promise<void>,
  delivery: "final_receipt" | "notification" = "final_receipt",
  sameAccount = false,
) {
  await withLedgerDb(async (db, dbUrl) => {
    const fixture = await seedFixture(db);
    await fixture.ledger.creditWallet({
      billing_account_id: fixture.billingAccount.id,
      currency: "PTS",
      external_ref: "supplier-webhook-credit",
      amount_atoms: "1000",
      kind: "CASH",
    });
    const other = sameAccount
      ? await fixture.catalog.upsertChannel({
          ...fixture.channelB,
          account_id: fixture.accountA.id,
          state: "PAUSED",
        })
      : fixture.channelB;
    const scope = {
      account_id: fixture.accountA.id,
      channel_id: fixture.channelA.id,
      currency: "USD",
    };
    async function acquire(channel = fixture.channelA) {
      const requestId = crypto.randomUUID();
      const attemptId = crypto.randomUUID();
      const hold = await fixture.ledger.acquireHold({
        request_id: requestId,
        attempt_id: attemptId,
        billing_account_id: fixture.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: requestId,
        customer_atoms: "100",
        supplier_account_id: channel.account_id,
        supplier_channel_id: channel.id,
        supplier_currency: "USD",
        supplier_atoms: "40",
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      });
      expect(hold).toMatchObject({ ok: true });
      return Object.assign(
        () => fixture.ledger.markUnknown(requestId, new Map([[attemptId, providerId]])),
        { request_id: requestId, attempt_id: attemptId },
      );
    }
    const markUnknown = await acquire();

    await using resources = new AsyncDisposableStack();
    const gateway = createGatewayRuntime({
      config: makeConfig({ databaseUrl: dbUrl }),
      db,
      wasmExecutor: null,
    });
    resources.defer(() => gateway.close());
    await gateway.start();
    const internalServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => gateway.internalApp.fetch(request),
    });
    resources.defer(() => internalServer.stop(true));
    const receipt = {
      request_id_path: "request",
      status_path: "state",
      final_value: "billed",
      evidence_path: "ref",
      cost_path: "amount",
      cost_format: "decimal",
    };
    const accounting = createSupplierAccountingRepository(db);
    for (const [id, account, channel, credential, encoding] of [
      ["fixture-source", fixture.accountA.id, fixture.channelA.id, "FIXTURE", "hex"],
      ["other-source", other.account_id, other.id, "OTHER", "base64"],
    ] as const) {
      expect(
        await accounting.publish(
          id,
          supplierAccountingWriteSchema.parse({
            account_id: account,
            channel_id: channel,
            expected_revision: 0,
            active: true,
            webhook: {
              currency: "USD",
              credential,
              signature_encoding: encoding,
              receipt,
              delivery,
            },
            poll: {
              currency: "USD",
              credential,
              endpoint: "https://billing.example.test/receipts",
              receipt,
            },
          }),
          "fixture",
        ),
      ).toMatchObject({ status: "published", revision: 1 });
    }
    const console = createConsoleRuntime({
      config: loadConsoleConfigFromEnv({
        CONSOLE_DATABASE_URL: dbUrl,
        GATEWAY_INTERNAL_URL: internalServer.url.origin,
        OUTBOX_WEBHOOK_TOKEN: "fixture-outbox-token-0123456789",
        ...localConsoleTokenEnvironment(OPERATOR_TOKEN),
        SUPPLIER_WEBHOOK_SECRET_7_FIXTURE_FIXTURE_DSOURCE: secret,
        SUPPLIER_WEBHOOK_SECRET_5_OTHER_OTHER_DSOURCE: otherSecret,
      }),
    });
    resources.defer(() => console.close());
    const consoleServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => console.fetchClient(request),
    });
    resources.defer(() => consoleServer.stop(true));
    function sendSigned(
      body: BodyInit,
      signedBody: typeof event,
      timestamp = String(Math.floor(Date.now() / 1000)),
      otherSource = false,
    ) {
      const source = otherSource ? "other-source" : "fixture-source";
      const signature = createHmac("sha256", otherSource ? otherSecret : secret)
        .update(`${timestamp}.${JSON.stringify(signedBody)}`)
        .digest(otherSource ? "base64" : "hex");
      return fetch(
        new URL(`/api/v1/integrations/upstream-reconciliation/${source}`, consoleServer.url),
        {
          method: "POST",
          body,
          signal: AbortSignal.timeout(2500),
          headers: {
            "content-type": "application/json",
            "x-webhook-signature": signature,
            "x-webhook-timestamp": timestamp,
          },
        },
      );
    }
    const inbox = createSupplierReceiptInbox(db, fixture.ledger);
    async function importInbox() {
      await db`UPDATE public.supplier_receipt_inbox SET next_at = now() WHERE status = 'PENDING'`;
      await inbox.apply(5, new AbortController().signal);
    }
    function financeRequest(leaf: string, ownAccount: boolean, body?: object) {
      const account = ownAccount ? fixture.accountA.id : fixture.accountB.id;
      return fetch(
        new URL(
          `/internal/v1/upstream-accounts/${account}/accounting-connections/fixture-source/${leaf}`,
          internalServer.url,
        ),
        {
          method: body ? "POST" : "GET",
          headers: {
            authorization: `Bearer ${OPERATOR_TOKEN}`,
            ...(body && { "content-type": "application/json" }),
          },
          ...(body && { body: JSON.stringify(body) }),
        },
      );
    }
    const actor = crypto.randomUUID();
    await run({
      send: (body = event, options = {}) =>
        sendSigned(
          JSON.stringify(body),
          options.signedBody ?? body,
          options.timestamp,
          options.otherSource,
        ),
      sendOpenBody: () =>
        sendSigned(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(64 * 1024 + 1));
            },
          }),
          event,
        ),
      markUnknown,
      settleWithoutReceipt: async () => {
        await markUnknown();
        return fixture.ledger.resolveSupplierAttempt({
          request_id: markUnknown.request_id,
          attempt_id: markUnknown.attempt_id,
          evidence_ref: "prior-supplier-settlement",
          reason: "Previously settled through the accounting API",
          actor: "fixture",
          action: "SETTLE",
          supplier_cost_atoms: "19",
        });
      },
      markOtherUnknown: async () => (await acquire(other))(),
      addAmbiguousAttempt: async () => (await acquire())(),
      claimAndSubmitPoll: async (disableBeforeResponse, cost = "19") => {
        const claim = await fixture.ledger.claimReconciliationPoll(
          { ...scope, notification_source: "fixture-source" },
          1000,
        );
        expect(claim?.provider_request_id).toBe(providerId);
        if (disableBeforeResponse) {
          expect(
            await accounting.publish(
              "fixture-source",
              supplierAccountingWriteSchema.parse({
                account_id: scope.account_id,
                channel_id: scope.channel_id,
                active: false,
                expected_revision: 1,
                import_currency: "USD",
              }),
              "fixture",
            ),
          ).toEqual({ status: "published", revision: 2 });
        }
        return inbox.receivePolled(
          {
            ...scope,
            source: "fixture-source",
            revision: 1,
            provider_request_id: providerId,
            evidence_ref: event.ref,
            verdict: "FINAL",
            supplier_cost_atoms: cost,
            actor: "provider-reconciliation-poll",
          },
          claim!,
        );
      },
      notificationState: async () => {
        const [row] =
          await db`SELECT status, review_reason, supplier_cost_atoms FROM public.supplier_receipt_inbox WHERE source='fixture-source' AND evidence_ref=${event.ref}`;
        return row;
      },
      transferChannel: async () => {
        await fixture.catalog.upsertChannel({
          ...fixture.channelA,
          account_id: fixture.accountB.id,
          state: "PAUSED",
        });
      },
      supplierSpent: async () =>
        (await fixture.ledger.getSupplierBalance(fixture.accountA.id, "USD")).spent_atoms,
      customerReserved: async () =>
        (await fixture.ledger.getWallet(fixture.billingAccount.id, "PTS"))?.reserved_atoms,
      importInbox,
      expireMatching: () =>
        db`UPDATE public.supplier_receipt_inbox SET match_until = now() - interval '1 second' WHERE source = 'fixture-source'`,
      target: { request_id: markUnknown.request_id, attempt_id: markUnknown.attempt_id },
      decide: (action, ownAccount = true) =>
        financeRequest("review", ownAccount, { actor, decision: action }),
      upload: (ownAccount = true) =>
        financeRequest("import", ownAccount, {
          currency: "USD",
          revision: 1,
          items: [
            { provider_request_id: providerId, evidence_ref: event.ref, supplier_cost_atoms: "19" },
          ],
        }),
      review: async (ownAccount = true, state = "REVIEW") => {
        const response = await financeRequest(`review?status=${state}`, ownAccount);
        expect(response.status).toBe(200);
        return response.json();
      },
      process: async () => {
        await importInbox();
        return fixture.ledger.processReconciliation(5);
      },
    });
  });
}

test("a signed supplier receipt is applied once to the bound pending attempt", () =>
  withWebhook(async (fixture) => {
    await fixture.markUnknown();
    const simultaneous = await Promise.all([fixture.send(), fixture.send()]);
    simultaneous.sort((a, b) => a.status - b.status);
    expect(simultaneous.map((response) => response.status)).toEqual([200, 202]);
    expect(await simultaneous[0]!.json()).toEqual({ status: "replayed" });
    expect(await simultaneous[1]!.json()).toEqual({ status: "accepted" });
    expect(await fixture.supplierSpent()).toBe("0");
    expect(await fixture.process()).toEqual({ receipts: 1, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("19");
    expect(await fixture.customerReserved()).toBe("100");

    const replay = await fixture.send();
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ status: "replayed" });
    const conflict = await fixture.send({ ...event, amount: "0" });
    expect(conflict.status).toBe(409);
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("19");
  }));

test("delivery before the supplier identity is recorded survives without a supplier retry", () =>
  withWebhook(async (fixture) => {
    const early = await fixture.send();
    expect(early.status).toBe(202);
    expect(await early.json()).toEqual({ status: "accepted" });
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    await fixture.markUnknown();
    expect(await fixture.process()).toEqual({ receipts: 1, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("19");
    expect((await fixture.send()).status).toBe(200);
  }));

test("an altered amount or stale signature cannot create a supplier receipt", () =>
  withWebhook(async (fixture) => {
    await fixture.markUnknown();
    const altered = await fixture.send({ ...event, amount: "0" }, { signedBody: event });
    expect(altered.status).toBe(401);
    expect(await altered.json()).toMatchObject({ error: { code: "invalid_webhook_signature" } });
    const stale = await fixture.send(event, {
      timestamp: String(Math.floor(Date.now() / 1000) - 600),
    });
    expect(stale.status).toBe(401);
    expect(await stale.json()).toMatchObject({ error: { code: "invalid_webhook_signature" } });
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("0");
    expect((await fixture.send()).status).toBe(202);
  }));

test("a valid signature for another configured supplier cannot settle this attempt", () =>
  withWebhook(async (fixture) => {
    await fixture.markUnknown();
    const wrongScope = await fixture.send(event, { otherSource: true });
    expect(wrongScope.status).toBe(202);
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect((await fixture.send()).status).toBe(202);
  }));

test("a provider request ID matching multiple attempts stays in reconciliation", () =>
  withWebhook(async (fixture) => {
    await fixture.markUnknown();
    await fixture.addAmbiguousAttempt();
    const result = await fixture.send();
    expect(result.status).toBe(202);
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect((await fixture.send()).status).toBe(409);
    expect(await fixture.supplierSpent()).toBe("0");
  }));

test.each([1, 2])(
  "property: automatic polling imports a receipt only for one scoped attempt (%i)",
  (attempts) =>
    withWebhook(async (fixture) => {
      await fixture.markUnknown();
      if (attempts > 1) await fixture.addAmbiguousAttempt();
      expect(await fixture.claimAndSubmitPoll()).toEqual({
        status: attempts === 1 ? "accepted" : "identity_conflict",
      });
      expect(await fixture.process()).toEqual({ receipts: attempts === 1 ? 1 : 0, waivers: 0 });
      expect(await fixture.supplierSpent()).toBe(attempts === 1 ? "19" : "0");
    }),
);

test("property: a single receipt arriving after the polling source was disabled cannot settle", () =>
  withWebhook(async (fixture) => {
    await fixture.markUnknown();
    expect(await fixture.claimAndSubmitPoll(true)).toEqual({ status: "source_changed" });
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("0");
  }));

test.each([false, true])(
  "property: a receipt ID reused in another channel settles independently (reverse %p)",
  (reverse) =>
    withWebhook(
      async (fixture) => {
        await fixture.markUnknown();
        await fixture.markOtherUnknown();
        for (const otherSource of [reverse, !reverse]) {
          expect((await fixture.send(event, { otherSource })).status).toBe(202);
        }
        expect(await fixture.process()).toEqual({ receipts: 2, waivers: 0 });
        expect(await fixture.supplierSpent()).toBe("38");
      },
      "final_receipt",
      true,
    ),
);

test("property: an existing receipt source still settles the original account after its channel moved", () =>
  withWebhook(async (fixture) => {
    await fixture.markUnknown();
    await fixture.transferChannel();
    expect((await fixture.send()).status).toBe(202);
    expect(await fixture.process()).toEqual({ receipts: 1, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("19");
  }));

test.each([
  ["inbox", "0"],
  ["inbox", "0.000000000000000023"],
  ["ledger", "0"],
  ["ledger", "0.000000000000000023"],
] as const)(
  "property: conflicting signed evidence while %s is pending cannot debit the original amount (%s)",
  (stage, amount) =>
    withWebhook(async (fixture) => {
      await fixture.markUnknown();
      expect((await fixture.send()).status).toBe(202);
      if (stage === "ledger") await fixture.importInbox();
      expect((await fixture.send({ ...event, amount })).status).toBe(409);
      expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
      expect(await fixture.supplierSpent()).toBe("0");
      expect(await fixture.customerReserved()).toBe("100");
      expect(await fixture.review()).toMatchObject({
        items: [
          {
            evidence_ref: event.ref,
            provider_request_id: providerId,
            currency: "USD",
            supplier_cost_atoms: "19",
            review_reason: "conflicting_delivery",
          },
        ],
        next_offset: null,
      });
      expect(await fixture.review(false)).toEqual({ items: [], next_offset: null });
    }),
);

test("symptom: a chunked supplier webhook waits beyond its limit for the full body", () =>
  withWebhook(async (fixture) => {
    const result = await fixture.sendOpenBody();
    expect(result.status).toBe(413);
    expect(await result.json()).toMatchObject({ error: { code: "body_too_large" } });
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
  }));

test("a signed notification is durably accepted without using the amount in its body", () =>
  withWebhook(async (fixture) => {
    await fixture.markUnknown();
    expect((await fixture.send()).status).toBe(202);
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("0");
    expect((await fixture.send({ ...event, amount: "9000" })).status).toBe(200);
  }, "notification"));

test.each(["19", "23"])(
  "property: a late notification polls a terminal attempt without charging it twice (%s)",
  (cost) =>
    withWebhook(async (fixture) => {
      await fixture.settleWithoutReceipt();
      expect(await fixture.supplierSpent()).toBe("19");
      expect((await fixture.send()).status).toBe(202);
      expect(await fixture.claimAndSubmitPoll(false, cost)).toMatchObject({
        status: cost === "19" ? "matched_terminal" : "settled_amount_mismatch",
      });
      expect(await fixture.notificationState()).toMatchObject({
        status: cost === "19" ? "MATCHED" : "REVIEW",
        review_reason: cost === "19" ? null : "settled_amount_mismatch",
        supplier_cost_atoms: null,
      });
      expect(await fixture.supplierSpent()).toBe("19");
      expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    }, "notification"),
);

test.each([
  ["original", "19"],
  ["conflict", "23"],
] as const)(
  "property: resolving a conflicting receipt uses the selected %s evidence exactly once",
  (evidence, cost) =>
    withWebhook(async (fixture) => {
      await fixture.markUnknown();
      expect((await fixture.send()).status).toBe(202);
      const disputed = { ...event, amount: "0.000000000000000023" };
      expect((await fixture.send(disputed)).status).toBe(409);
      expect(await fixture.review()).toMatchObject({
        items: [
          {
            review_revision: 2,
            supplier_cost_atoms: "19",
            conflicting_receipt: { supplier_cost_atoms: "23", provider_request_id: providerId },
          },
        ],
      });
      const decision = {
        action: "ASSOCIATE",
        evidence,
        evidence_ref: event.ref,
        expected_revision: 2,
        reason: "Verified supplier statement",
        ...fixture.target,
      };
      expect((await fixture.decide(decision, false)).status).toBe(409);
      expect((await fixture.decide({ ...decision, attempt_id: crypto.randomUUID() })).status).toBe(
        422,
      );
      expect(await fixture.supplierSpent()).toBe("0");
      expect((await fixture.decide(decision)).status).toBe(200);
      expect(await fixture.process()).toEqual({ receipts: 1, waivers: 0 });
      expect((await fixture.decide(decision)).status).toBe(409);
      expect((await fixture.send()).status).toBe(200);
      expect((await fixture.send(disputed)).status).toBe(200);
      expect(await fixture.review()).toEqual({ items: [], next_offset: null });
      const newDelivery = { ...event, amount: "0.000000000000000031" };
      expect((await fixture.send(newDelivery)).status).toBe(409);
      expect(await fixture.review()).toMatchObject({
        items: [
          {
            conflicting_receipt: { supplier_cost_atoms: "31" },
            review_history: [
              { action: "ASSOCIATE", evidence, conflicting_receipt: { supplier_cost_atoms: "23" } },
            ],
          },
        ],
      });
      expect(await fixture.supplierSpent()).toBe(cost);
    }),
);

test("property: archived conflict stays closed during repeated source delivery and keeps both evidence versions", () =>
  withWebhook(async (fixture) => {
    await fixture.markUnknown();
    expect((await fixture.send()).status).toBe(202);
    const conflicting = { ...event, amount: "0" };
    expect((await fixture.send(conflicting)).status).toBe(409);
    const decision = {
      action: "ARCHIVE",
      evidence_ref: event.ref,
      expected_revision: 2,
      reason: "Supplier voided evidence",
    };
    expect((await fixture.decide(decision)).status).toBe(200);
    expect((await fixture.send()).status).toBe(200);
    expect((await fixture.send(conflicting)).status).toBe(409);
    expect(await fixture.review()).toEqual({ items: [], next_offset: null });
    expect(await fixture.review(true, "ARCHIVED")).toMatchObject({
      items: [
        {
          status: "ARCHIVED",
          supplier_cost_atoms: "19",
          conflicting_receipt: { supplier_cost_atoms: "0" },
          review_history: [{ action: "ARCHIVE", reason: "Supplier voided evidence" }],
        },
      ],
    });
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("0");
  }));

test.each(["original", "conflict"] as const)(
  "property: new evidence stops a pending manual association that selected %s",
  (evidence) =>
    withWebhook(async (fixture) => {
      await fixture.markUnknown();
      expect((await fixture.send()).status).toBe(202);
      expect((await fixture.send({ ...event, amount: "0.000000000000000023" })).status).toBe(409);
      expect(
        (
          await fixture.decide({
            action: "ASSOCIATE",
            evidence,
            evidence_ref: event.ref,
            expected_revision: 2,
            reason: "Verified earlier statement",
            ...fixture.target,
          })
        ).status,
      ).toBe(200);
      expect((await fixture.send({ ...event, amount: "0.000000000000000031" })).status).toBe(409);
      expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
      expect(await fixture.supplierSpent()).toBe("0");
    }),
);

test("property: retrying an expired unmatched receipt can attach to a later request without a new delivery", () =>
  withWebhook(async (fixture) => {
    expect((await fixture.send()).status).toBe(202);
    await fixture.expireMatching();
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect(await fixture.review()).toMatchObject({
      items: [{ review_reason: "receipt_timeout", review_revision: 2 }],
    });
    expect(
      (
        await fixture.decide({
          action: "RETRY",
          evidence_ref: event.ref,
          expected_revision: 2,
          reason: "Supplier identified the request",
        })
      ).status,
    ).toBe(200);
    await fixture.markUnknown();
    expect(await fixture.process()).toEqual({ receipts: 1, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("19");
  }));

test.each(["19", "23"])(
  "property: a receipt for a closed attempt compares %s atoms without debiting twice",
  (amount) =>
    withWebhook(async (fixture) => {
      expect(await fixture.settleWithoutReceipt()).toMatchObject({ ok: true });
      expect((await fixture.send({ ...event, amount: "0.0000000000000000" + amount })).status).toBe(
        202,
      );
      expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
      expect(await fixture.supplierSpent()).toBe("19");
      if (amount === "19") {
        expect(await fixture.review()).toEqual({ items: [], next_offset: null });
        expect((await fixture.send()).status).toBe(200);
      } else {
        expect(await fixture.review()).toMatchObject({
          items: [{ review_reason: "settled_amount_mismatch" }],
        });
      }
    }),
);

test("property: statement import resolves external IDs through the same idempotent supplier inbox", () =>
  withWebhook(async (fixture) => {
    expect((await fixture.upload(false)).status).toBe(409);
    expect(await fixture.supplierSpent()).toBe("0");
    await fixture.markUnknown();
    const imported = await fixture.upload();
    expect(imported.status).toBe(200);
    expect(await imported.json()).toMatchObject({
      results: [{ status: "accepted", evidence_ref: event.ref }],
    });
    expect((await fixture.send()).status).toBe(200);
    expect(await fixture.process()).toEqual({ receipts: 1, waivers: 0 });
    const repeated = await fixture.upload();
    expect(await repeated.json()).toMatchObject({ results: [{ status: "replayed" }] });
    expect(await fixture.process()).toEqual({ receipts: 0, waivers: 0 });
    expect(await fixture.supplierSpent()).toBe("19");
  }));
