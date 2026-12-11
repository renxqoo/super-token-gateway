import { expect, test } from "bun:test";
import { Hono } from "hono";
import type { SQL } from "bun";
import type { createLedgerQueries } from "@gateway/ledger";
import type { ProxyDependencies } from "../inference/types.ts";
import { registerPublicMetadataRoutes } from "../public-metadata.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";

type WalletSnapshot = NonNullable<Awaited<ReturnType<ProxyDependencies["ledger"]["getWallet"]>>>;

function createCreditsApp(wallet: WalletSnapshot | null) {
  const rawKey = `sk_${"a".repeat(43)}`;
  const account = makeBillingAccount("acct-credits", 8);
  const key = makeApiKey(rawKey, account.id);
  const snap = makeSnapshot(1, [account], [key]);
  snap.models.set("count-fixture", {
    name: "count-fixture",
    operations: ["messages", "responses"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 100,
    enabled: true,
  });
  const proxyDeps = makeFakeDeps(snap, makeConfig());
  proxyDeps.ledger = {
    getWallet: async () => wallet,
  } as unknown as typeof proxyDeps.ledger;
  const app = new Hono();
  registerPublicMetadataRoutes(app, {
    db: {} as SQL,
    queries: {} as ReturnType<typeof createLedgerQueries>,
    proxyDeps,
  });
  return { app, rawKey };
}

test("property: count endpoints cannot present missing or remote conversation content as a complete count", async () => {
  const { app, rawKey } = createCreditsApp(null);
  for (const [path, content, remote] of [
    [
      "/v1/messages/count_tokens",
      { messages: [{ role: "user", content: "hello" }] },
      { container: "server-context" },
    ],
    ["/v1/responses/input_tokens", { input: "hello" }, { previous_response_id: "resp_remote" }],
    [
      "/v1/responses/input_tokens",
      { input: "hello" },
      { input: [{ type: "item_reference", id: "item_remote" }] },
    ],
  ] as const) {
    const count = (fields: object) =>
      app.request(path, {
        method: "POST",
        headers: { authorization: `Bearer ${rawKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "count-fixture", ...fields }),
      });
    const ordinary = await count(content);
    expect(ordinary.status).toBe(200);
    expect(ordinary.headers.get("x-gateway-token-count-source")).toBe("client-estimate");
    expect((await count({ ...content, ...remote })).status).toBe(422);
    expect((await count({})).status).toBe(400);
  }
});

function makeWallet(overrides: Partial<WalletSnapshot> = {}): WalletSnapshot {
  return {
    id: "wallet-credits-1",
    billing_account_id: "acct-credits",
    currency: "USD",
    policy: "GIFT_FIRST",
    available_atoms: "0",
    reserved_atoms: "0",
    spent_atoms: "0",
    expired_atoms: "0",
    debt_atoms: "0",
    credit_limit_atoms: "1000000000000000000",
    credit_reserved_atoms: "0",
    credit_policy_version: "1",
    manual_frozen: false,
    evidence_disputed: false,
    freeze_reason: null,
    ...overrides,
  };
}

test.each([
  {
    name: "zero available balance hides available credit despite positive configured cap",
    wallet: makeWallet({
      available_atoms: "0",
      debt_atoms: "0",
      credit_limit_atoms: "1000000000000000000",
      credit_reserved_atoms: "0",
    }),
    expectedAvailableCredit: "0",
    expectedFrozen: false,
  },
  {
    name: "unsettled debt hides available credit even when available balance is positive",
    wallet: makeWallet({
      available_atoms: "996988369449410082",
      debt_atoms: "243026000000000216",
      credit_limit_atoms: "1000000000000000000",
      credit_reserved_atoms: "0",
    }),
    expectedAvailableCredit: "0",
    expectedFrozen: false,
  },
  {
    name: "frozen wallet hides available credit and reports frozen true",
    wallet: makeWallet({
      available_atoms: "500000000000000000",
      debt_atoms: "0",
      credit_limit_atoms: "1000000000000000000",
      manual_frozen: true,
      freeze_reason: "MANUAL",
    }),
    expectedAvailableCredit: "0",
    expectedFrozen: true,
  },
  {
    name: "credit exposure freeze reports frozen without a manual or evidence freeze",
    wallet: makeWallet({
      available_atoms: "500000000000000000",
      credit_limit_atoms: "1000000000000000000",
      credit_reserved_atoms: "1000000000000000001",
      freeze_reason: "CREDIT_LIMIT_EXCEEDED",
    }),
    expectedAvailableCredit: "0",
    expectedFrozen: true,
  },
  {
    name: "positive available balance with zero debt exposes remaining credit headroom",
    wallet: makeWallet({
      available_atoms: "50000000000000000",
      debt_atoms: "0",
      credit_limit_atoms: "1000000000000000000",
      credit_reserved_atoms: "250000000000000000",
    }),
    expectedAvailableCredit: "750000000000000000",
    expectedFrozen: false,
  },
])(
  "symptom: /v1/credits reports misleading spendable credit ($name)",
  async ({ wallet, expectedAvailableCredit, expectedFrozen }) => {
    const { app, rawKey } = createCreditsApp(wallet);
    const res = await app.request("/v1/credits", {
      headers: { authorization: `Bearer ${rawKey}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      currency: "USD",
      total_credits_atoms: wallet.available_atoms,
      credit_limit_atoms: wallet.credit_limit_atoms,
      available_credit_atoms: expectedAvailableCredit,
      debt_atoms: wallet.debt_atoms,
      frozen: expectedFrozen,
    });
  },
);
