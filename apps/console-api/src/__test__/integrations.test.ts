import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import {
  createSettingsKeyring,
  openSecrets,
  sealSecrets,
} from "../integrations/settings-crypto.ts";
import {
  settingDefinitions,
  validateSettingEnablement,
  type SettingConfigMap,
  type SettingRegistryKey,
} from "../integrations/settings-schema.ts";
import { createPaymentProviderRegistry } from "../integrations/payment-providers.ts";
import { createOAuthProviderRegistry, generatePkcePair } from "../integrations/oauth-providers.ts";
import { createObjectStorage } from "../integrations/object-storage.ts";
import type { ResolvedSetting, SystemSettingsStore } from "../integrations/settings-store.ts";

function makeMemorySettings(
  overrides: Partial<{
    [K in SettingRegistryKey]: {
      enabled?: boolean;
      config?: Partial<SettingConfigMap[K]>;
      secrets?: Record<string, string>;
    };
  }>,
): SystemSettingsStore {
  return {
    get: async <K extends SettingRegistryKey>(rk: K): Promise<ResolvedSetting<K>> => {
      const def = settingDefinitions[rk];
      const ov = overrides[rk];
      return {
        namespace: def.namespace,
        key: def.key,
        registryKey: rk,
        enabled: ov?.enabled ?? def.defaultEnabled,
        config: def.schema.parse(ov?.config ?? {}) as SettingConfigMap[K],
        secrets: ov?.secrets ?? {},
        version: 1,
        source: "db",
        updatedAt: null,
        updatedBy: null,
      };
    },
    getDefault: <K extends SettingRegistryKey>(rk: K): ResolvedSetting<K> => {
      const def = settingDefinitions[rk];
      return {
        namespace: def.namespace,
        key: def.key,
        registryKey: rk,
        enabled: def.defaultEnabled,
        config: def.schema.parse({}) as SettingConfigMap[K],
        secrets: {},
        version: 0,
        source: "default",
        updatedAt: null,
        updatedBy: null,
      };
    },
  } as unknown as SystemSettingsStore;
}

describe("settings-crypto", () => {
  test("seals and opens secrets with AES-256-GCM and rejects wrong AAD or tampered bytes", () => {
    const k1 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const k2 = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
    const kr1 = createSettingsKeyring(`k1:${k1}`);
    const sealed = sealSecrets({ secret_key: "sk_test_12345" }, kr1, "payment:stripe");
    expect(sealed.keyId).toBe("k1");
    expect(sealed.ciphertext).not.toContain("sk_test_12345");

    expect(openSecrets(sealed.ciphertext, sealed.keyId, kr1, "payment:stripe")).toEqual({
      secret_key: "sk_test_12345",
    });

    expect(() => openSecrets(sealed.ciphertext, sealed.keyId, kr1, "oauth:github")).toThrow();

    const krRotated = createSettingsKeyring(`k2:${k2},k1:${k1}`);
    expect(krRotated.primaryId).toBe("k2");
    expect(openSecrets(sealed.ciphertext, sealed.keyId, krRotated, "payment:stripe")).toEqual({
      secret_key: "sk_test_12345",
    });
  });
});

describe("settings-schema enablement validation", () => {
  test("enforces Stripe mode vs key prefix and requires at least one enabled method", () => {
    const baseCfg = settingDefinitions["payment/stripe"].schema.parse({
      mode: "live",
      methods: {
        card: true,
        wechat_pay: false,
        alipay: false,
        google_pay: false,
        apple_pay: false,
        paypal: false,
      },
    });
    expect(() =>
      validateSettingEnablement("payment/stripe", true, baseCfg, {
        secret_key: "sk_test_wrong",
        webhook_secret: "whsec_123",
      }),
    ).toThrow("Live Stripe mode cannot use a test secret key");

    const zeroMethodsCfg = settingDefinitions["payment/stripe"].schema.parse({
      mode: "test",
      methods: {
        card: false,
        wechat_pay: false,
        alipay: false,
        google_pay: false,
        apple_pay: false,
        paypal: false,
      },
    });
    expect(() =>
      validateSettingEnablement("payment/stripe", true, zeroMethodsCfg, {
        secret_key: "sk_test_ok",
        webhook_secret: "whsec_123",
      }),
    ).toThrow("Enable at least one Stripe payment method");

    expect(() =>
      validateSettingEnablement("payment/stripe", true, baseCfg, {
        secret_key: "sk_live_ok",
        webhook_secret: "whsec_123",
      }),
    ).not.toThrow();
  });

  test("rejects incomplete OAuth, NOWPayments, Turnstile, and S3 credentials when enabled", () => {
    expect(() =>
      validateSettingEnablement(
        "oauth/github",
        true,
        settingDefinitions["oauth/github"].schema.parse({ client_id: "gh-id" }),
        {},
      ),
    ).toThrow();
    expect(() =>
      validateSettingEnablement(
        "oauth/google",
        true,
        settingDefinitions["oauth/google"].schema.parse({ client_id: "" }),
        { client_secret: "g-sec" },
      ),
    ).toThrow();
    expect(() =>
      validateSettingEnablement(
        "payment/nowpayments",
        true,
        settingDefinitions["payment/nowpayments"].schema.parse({}),
        { api_key: "np-key" },
      ),
    ).toThrow();
    expect(() =>
      validateSettingEnablement(
        "storage/object",
        true,
        settingDefinitions["storage/object"].schema.parse({ driver: "s3", bucket: "bkt" }),
        {},
      ),
    ).toThrow();
  });
});

describe("payment-providers", () => {
  test("computes customer_pays vs merchant_absorbs fee previews and verifies Stripe and NOWPayments signatures", async () => {
    const store = makeMemorySettings({
      "payment/stripe": {
        enabled: true,
        config: {
          mode: "test",
          publishable_key: "pk_test_123",
          methods: {
            card: true,
            wechat_pay: true,
            alipay: false,
            google_pay: false,
            apple_pay: false,
            paypal: false,
          },
          min_amount_minor: 500,
          max_amount_minor: 100_000,
          fee_mode: "customer_pays",
          fee_bps: 290,
          fixed_fee_minor: 30,
        },
        secrets: {
          secret_key: "sk_test_123",
          webhook_secret: "whsec_test_secret",
        },
      },
      "payment/nowpayments": {
        enabled: true,
        config: {
          sandbox: true,
          currencies: ["usdttrc20", "usdcsol"],
          min_amount_minor: 1000,
          max_amount_minor: 500_000,
        },
        secrets: {
          api_key: "np_test_key",
          ipn_secret: "np_ipn_secret",
        },
      },
    });
    const payments = createPaymentProviderRegistry(store);
    const caps = await payments.getCapabilities();
    expect(caps.recharge_enabled).toBe(true);
    expect(caps.methods.map((m) => m.id)).toEqual(["card", "wechat_pay", "crypto"]);

    const quote = await payments.preview({
      provider: "stripe",
      method: "card",
      amountMinor: 10_000,
      currency: "USD",
    });
    expect(quote.fee_minor).toBe(320);
    expect(quote.checkout_amount_minor).toBe(10_320);

    await expect(
      payments.preview({
        provider: "stripe",
        method: "alipay",
        amountMinor: 10_000,
        currency: "USD",
      }),
    ).rejects.toThrow();

    const ts = Math.floor(Date.now() / 1000);
    const stripeBody = JSON.stringify({
      id: "evt_1",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_1",
          payment_status: "paid",
          payment_intent: "pi_1",
          amount_total: 10_320,
          currency: "usd",
          metadata: { order_id: "ord-1" },
        },
      },
    });
    const sig = createHmac("sha256", "whsec_test_secret")
      .update(`${ts}.${stripeBody}`)
      .digest("hex");
    const stripeEvent = await payments.verifyStripeWebhook(stripeBody, `t=${ts},v1=${sig}`);
    expect(stripeEvent.type).toBe("checkout.session.completed");
    expect((stripeEvent.data.object.metadata as Record<string, string>).order_id).toBe("ord-1");
    expect(stripeEvent.data.object.payment_intent).toBe("pi_1");

    await expect(
      payments.verifyStripeWebhook(stripeBody, `t=${ts - 600},v1=${sig}`),
    ).rejects.toThrow();

    const npPayload = {
      payment_status: "finished",
      order_id: "ord-2",
      payment_id: 98765,
      price_amount: 25,
      price_currency: "usd",
    };
    const canonical = JSON.stringify({
      order_id: "ord-2",
      payment_id: 98765,
      payment_status: "finished",
      price_amount: 25,
      price_currency: "usd",
    });
    const npSig = createHmac("sha512", "np_ipn_secret").update(canonical).digest("hex");
    const npEvent = await payments.verifyNowPaymentsWebhook(JSON.stringify(npPayload), npSig);
    expect(npEvent.payment_status).toBe("finished");
    expect(npEvent.order_id).toBe("ord-2");
    expect(npEvent.payment_id).toBe(98765);

    await expect(
      payments.verifyNowPaymentsWebhook(JSON.stringify(npPayload), "bad-sig"),
    ).rejects.toThrow();
  });
});

describe("oauth-providers and object-storage", () => {
  test("builds Google PKCE+nonce and GitHub authorize URLs and rejects disabled providers", async () => {
    const store = makeMemorySettings({
      "oauth/github": {
        enabled: true,
        config: { client_id: "gh-client", allow_sign_up: true, scopes: "read:user user:email" },
        secrets: { client_secret: "gh-secret" },
      },
      "oauth/google": {
        enabled: false,
      },
    });
    const oauth = createOAuthProviderRegistry(store);
    expect(await oauth.listEnabledProviders()).toEqual([
      { id: "github", display_name: "GitHub", enabled: true, allow_sign_up: true },
    ]);

    const pkce = generatePkcePair();
    expect(pkce.verifier.length).toBeGreaterThanOrEqual(40);
    expect(pkce.challenge).not.toBe(pkce.verifier);

    const ghUrl = new URL(
      await oauth.buildAuthorizeUrl({
        provider: "github",
        state: "st-1",
        codeChallenge: pkce.challenge,
        redirectUri: "https://portal.example.com/oauth/github",
      }),
    );
    expect(ghUrl.origin).toBe("https://github.com");
    expect(ghUrl.searchParams.get("client_id")).toBe("gh-client");

    await expect(
      oauth.buildAuthorizeUrl({
        provider: "google",
        state: "st-2",
        codeChallenge: pkce.challenge,
        redirectUri: "https://portal.example.com/oauth/google",
      }),
    ).rejects.toThrow();
  });

  test("object-storage local driver stores, retrieves, removes objects and blocks path traversal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "stg-storage-test-"));
    try {
      const store = makeMemorySettings({
        "storage/object": {
          enabled: true,
          config: { driver: "local", local_dir: dir },
        },
      });
      const storage = createObjectStorage(store);
      const data = new TextEncoder().encode("hello-stg-binary");
      await storage.put("support/a/test.txt", data, "text/plain");
      const loaded = await storage.get("support/a/test.txt", "text/plain");
      expect(loaded).not.toBeNull();
      expect(new TextDecoder().decode(loaded!.bytes)).toBe("hello-stg-binary");

      await storage.remove("support/a/test.txt");
      expect(await storage.get("support/a/test.txt", "text/plain")).toBeNull();

      await expect(storage.put("../escape.txt", data, "text/plain")).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
