import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  auditBillingConservation,
  drainUsageDailyRollups,
  settleChargeBatch,
  type QuotaGuard,
} from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import type { SQL } from "bun";

export type SubdomainR2Context = {
  readonly db: SQL;
  readonly clientOrigin: string;
  readonly adminOrigin: string;
  readonly epayKey: string;
  readonly epayActiveLedger: Map<string, { status: number; trade_no: string; money: string }>;
  readonly sameOriginJson: (
    url: string,
    origin: string,
    body: Record<string, unknown>,
    opts?: { method?: string; cookie?: string },
  ) => Promise<Response>;
  readonly extractSetCookiePair: (response: Response, cookieName: string) => string | null;
};

function signEpayQuery(params: Record<string, string>, key: string): string {
  const canonical = Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "")
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((k) => `${k}=${params[k]!}`)
    .join("&");
  const sign = createHash("md5").update(`${canonical}${key}`, "utf8").digest("hex");
  return new URLSearchParams({ ...params, sign, sign_type: "MD5" }).toString();
}

export function registerSubdomainAuthR2Tests(getCtx: () => SubdomainR2Context): void {
  test("R2 security regressions: C4 self-referral, H1 control-char return_to, H2 %2e%2e traversal, H4 javascript URL, H6 usage redaction, M3 EPay GET webhook, M6 key revocation, L1 session rotation", async () => {
    const { db, clientOrigin, epayKey, epayActiveLedger, sameOriginJson, extractSetCookiePair } =
      getCtx();

    const email = `r2-user-${Date.now()}@example.com`;
    const reg = await sameOriginJson(`${clientOrigin}/api/v1/auth/register`, clientOrigin, {
      email,
      password: "StrongPassword123!",
      name: "R2 User",
    });
    expect(reg.status).toBe(201);
    const firstCookie = extractSetCookiePair(reg, "stg_client_session")!;
    const regBody = (await reg.json()) as {
      user: { id: string };
      organization: { id: string; referral_code: string };
    };
    const personalOrgId = regBody.organization.id;

    const relogin = await sameOriginJson(
      `${clientOrigin}/api/v1/auth/login`,
      clientOrigin,
      { email, password: "StrongPassword123!" },
      { cookie: firstCookie },
    );
    expect(relogin.status).toBe(200);
    const activeCookie = extractSetCookiePair(relogin, "stg_client_session")!;
    expect(activeCookie).not.toBe(firstCookie);
    expect(
      (await fetch(`${clientOrigin}/api/v1/auth/me`, { headers: { cookie: firstCookie } })).status,
    ).toBe(401);
    expect(
      (await fetch(`${clientOrigin}/api/v1/auth/me`, { headers: { cookie: activeCookie } })).status,
    ).toBe(200);

    const selfRefRes = await sameOriginJson(
      `${clientOrigin}/api/v1/orgs`,
      clientOrigin,
      {
        name: "Self Ref Org",
        settlement_currency: "USD",
        referral_code: regBody.organization.referral_code,
      },
      { cookie: activeCookie },
    );
    expect(selfRefRes.status).toBe(400);
    expect(((await selfRefRes.json()) as { error: { code: string } }).error.code).toBe(
      "self_referral_forbidden",
    );

    for (const badReturn of ["/\t/evil.com", "/\n/evil.com"]) {
      const startRes = await fetch(
        `${clientOrigin}/api/v1/auth/oauth/github/start?return_to=${encodeURIComponent(badReturn)}`,
        { redirect: "manual" },
      );
      expect(startRes.status).toBe(400);
    }

    const jsTopup = await sameOriginJson(
      `${clientOrigin}/api/v1/orgs/${personalOrgId}/orders/topup`,
      clientOrigin,
      {
        provider: "epay",
        fiat_currency: "CNY",
        fiat_amount_cents: 1000,
        return_url: "javascript:alert(1)",
      },
      { cookie: activeCookie },
    );
    expect(jsTopup.status).toBe(400);

    const keyCreate = await sameOriginJson(
      `${clientOrigin}/api/v1/orgs/${personalOrgId}/api-keys`,
      clientOrigin,
      { name: "R2 Playground Key" },
      { cookie: activeCookie },
    );
    expect(keyCreate.status).toBe(201);
    const { api_key: createdKey, secret_key: secretKey } = (await keyCreate.json()) as {
      api_key: { id: string };
      secret_key: string;
    };

    const traversal = await sameOriginJson(
      `${clientOrigin}/api/v1/orgs/${personalOrgId}/playground/proxy`,
      clientOrigin,
      {
        path: "/v1beta/models/%2e%2e/%2e%2e/metrics",
        api_key: secretKey,
        body: {},
      },
      { cookie: activeCookie },
    );
    expect(traversal.status).toBe(400);
    expect(((await traversal.json()) as { error: { code: string } }).error.code).toBe(
      "invalid_playground_path",
    );

    const [modelRow] = await db<{ id: string }[]>`
      SELECT id FROM public.models WHERE public_id = 'gpt-4o-mini' LIMIT 1
    `;
    const [chRow] = await db<{ id: string }[]>`SELECT id FROM public.channels LIMIT 1`;
    const [ckRow] = await db<{ id: string }[]>`SELECT id FROM public.channel_keys LIMIT 1`;
    await settleChargeBatch(db, [
      {
        requestId: fastUuidV7(),
        organizationId: personalOrgId,
        apiKeyId: createdKey.id,
        modelId: modelRow!.id,
        channelId: chRow!.id,
        channelKeyId: ckRow!.id,
        operation: "chat",
        status: "SETTLED",
        inputTokens: 100n,
        outputTokens: 50n,
        customerCurrency: "USD",
        customerCostAtoms: 200_000n,
        supplierCostUsdAtoms: 120_000n,
      },
    ]);
    await drainUsageDailyRollups(db);

    const usageRes = await fetch(`${clientOrigin}/api/v1/orgs/${personalOrgId}/usage`, {
      headers: { cookie: activeCookie },
    });
    expect(usageRes.status).toBe(200);
    const usageItems = ((await usageRes.json()) as { items: Record<string, unknown>[] }).items;
    expect(usageItems.length).toBeGreaterThanOrEqual(1);
    for (const item of usageItems) {
      expect("supplier_cost_usd_atoms" in item).toBe(false);
      expect("channel_id" in item).toBe(false);
      expect("channel_key_id" in item).toBe(false);
    }

    const summaryRes = await fetch(`${clientOrigin}/api/v1/orgs/${personalOrgId}/usage/summary`, {
      headers: { cookie: activeCookie },
    });
    expect(summaryRes.status).toBe(200);
    const summaryItems = ((await summaryRes.json()) as { items: Record<string, unknown>[] }).items;
    expect(summaryItems.length).toBeGreaterThanOrEqual(1);
    for (const item of summaryItems) {
      expect("supplier_cost_usd_atoms" in item).toBe(false);
      expect("channel_id" in item).toBe(false);
    }

    const epayOrdRes = await sameOriginJson(
      `${clientOrigin}/api/v1/orgs/${personalOrgId}/orders/topup`,
      clientOrigin,
      { provider: "epay", fiat_currency: "CNY", fiat_amount_cents: 7200 },
      { cookie: activeCookie },
    );
    expect(epayOrdRes.status).toBe(201);
    const epayOrderId = ((await epayOrdRes.json()) as { order: { id: string } }).order.id;
    epayActiveLedger.set(epayOrderId, { status: 1, trade_no: "EPAY_GET_001", money: "72.00" });
    const qs = signEpayQuery(
      {
        pid: "1001",
        trade_no: "EPAY_GET_001",
        out_trade_no: epayOrderId,
        trade_status: "TRADE_SUCCESS",
        money: "72.00",
      },
      epayKey,
    );
    const epayGetRes = await fetch(`${clientOrigin}/api/v1/webhooks/payments/epay?${qs}`);
    expect(epayGetRes.status).toBe(200);
    expect(await epayGetRes.text()).toBe("success");
    const [paidEpay] = await db<{ status: string }[]>`
      SELECT status FROM public.payment_orders WHERE id = ${epayOrderId}::uuid
    `;
    expect(paidEpay!.status).toBe("PAID");

    const delKey = await fetch(
      `${clientOrigin}/api/v1/orgs/${personalOrgId}/api-keys/${createdKey.id}`,
      {
        method: "DELETE",
        headers: {
          cookie: activeCookie,
          origin: clientOrigin,
          "sec-fetch-site": "same-origin",
        },
      },
    );
    expect(delKey.status).toBe(200);
    const resurrect = await sameOriginJson(
      `${clientOrigin}/api/v1/orgs/${personalOrgId}/api-keys/${createdKey.id}`,
      clientOrigin,
      { enabled: true },
      { method: "PATCH", cookie: activeCookie },
    );
    expect(resurrect.status).toBe(409);
    expect(((await resurrect.json()) as { error: { code: string } }).error.code).toBe(
      "api_key_revoked",
    );
  });
}

export async function assertChannelJsonbCrud(
  adminOrigin: string,
  adminCookie: string,
): Promise<void> {
  const created = await fetch(`${adminOrigin}/admin/v1/channels`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: adminOrigin, cookie: adminCookie },
    body: JSON.stringify({
      name: "jsonb-policy-check",
      provider_preset: "anthropic",
      base_url: "https://api.anthropic.com",
      routing_policy: { zdr: true, region: "us" },
      priority: 90,
      weight: 100,
      enabled: true,
    }),
  });
  expect(created.status).toBe(201);
  const channel = (
    (await created.json()) as {
      channel: { id: string; routing_policy: { zdr?: boolean; region?: string } };
    }
  ).channel;
  expect(channel.routing_policy).toEqual({ zdr: true, region: "us" });

  const patched = await fetch(`${adminOrigin}/admin/v1/channels/${channel.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", origin: adminOrigin, cookie: adminCookie },
    body: JSON.stringify({ routing_policy: { zdr: false, region: "cn" }, priority: 80 }),
  });
  expect(patched.status).toBe(200);
  expect(
    (
      (await patched.json()) as {
        channel: { routing_policy: { zdr?: boolean; region?: string } };
      }
    ).channel.routing_policy,
  ).toEqual({ zdr: false, region: "cn" });

  const removed = await fetch(`${adminOrigin}/admin/v1/channels/${channel.id}`, {
    method: "DELETE",
    headers: { origin: adminOrigin, cookie: adminCookie },
  });
  expect(removed.status).toBe(200);
}

export async function assertQuickstartConservation(db: SQL, quotaGuard: QuotaGuard): Promise<void> {
  const conservation = await auditBillingConservation(db, quotaGuard);
  expect(conservation.violations).toEqual([]);
  expect(conservation.ok).toBe(true);
  expect(conservation.i1CashDriftAtoms).toBe(0n);
  expect(conservation.i2GrantDriftAtoms).toBe(0n);
  expect(conservation.i3SubscriptionDriftAtoms).toBe(0n);
  expect(conservation.i4ChargeDriftAtoms).toBe(0n);
  expect(conservation.i4RefundDriftAtoms).toBe(0n);
  expect(conservation.i4DuplicateRequestIds).toBe(0);
  expect(conservation.i5BoundsViolations).toBe(0);
  expect(conservation.i6RedisDriftAtoms).toBe(0n);
  expect(conservation.i6RedisReservedAtoms).toBe(0n);
  expect(conservation.i6RedisHoldsCount).toBe(0);
  expect(conservation.i6KeySpendDriftAtoms).toBe(0n);
}
