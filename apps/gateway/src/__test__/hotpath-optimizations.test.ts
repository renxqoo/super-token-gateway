import { describe, expect, test } from "bun:test";
import type { ChannelRecord, PriceVersionRecord, RouteRecord } from "@gateway/ledger";
import { GatewayMetrics, parseOrCreateTrace } from "../observability.ts";
import { resolveEffectiveCustomerPrice } from "../pricing.ts";
import { adaptiveRouteProfile } from "../inference/provider-binding.ts";
import { InferenceTelemetry } from "../inference/telemetry.ts";
import {
  addBuiltinPlugin,
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeSnapshot,
} from "./proxy-fixture.ts";

describe("Gateway hot-path caches and telemetry copy-on-write", () => {
  test("resolveEffectiveCustomerPrice freezes base and multiplier-derived rates", () => {
    const accountId = crypto.randomUUID();
    const account = makeBillingAccount(accountId, 100);
    const key = makeApiKey(accountId, "sk-test-1");
    const snap = makeSnapshot(1, [account], [key]);
    const basePrice: PriceVersionRecord = {
      id: crypto.randomUUID(),
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: {
        input_tokens: { numerator: "10", denominator: "1" },
        output_tokens: { numerator: "20", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "256" },
      source_digest: "0".repeat(64),
    };
    snap.prices.set(basePrice.id, basePrice);
    expect(Object.isFrozen(basePrice.rates)).toBe(false);

    const direct = resolveEffectiveCustomerPrice(
      snap,
      accountId,
      "test-model",
      "chat",
      basePrice,
      "USD",
    );
    expect(Object.isFrozen(direct.price.rates)).toBe(true);
    expect(Object.isFrozen(direct.price.rates.input_tokens)).toBe(true);

    const overrideId = crypto.randomUUID();
    snap.pricingOverridesByBillingAccount.set(accountId, [
      {
        id: overrideId,
        billing_account_id: accountId,
        model_name: "test-model",
        operation: "chat",
        override_kind: "MULTIPLIER",
        billing_price_id: null,
        multiplier_numerator: "1",
        multiplier_denominator: "2",
        enabled: true,
      },
    ]);
    const multiplied = resolveEffectiveCustomerPrice(
      snap,
      accountId,
      "test-model",
      "chat",
      basePrice,
      "USD",
    );
    expect(multiplied.overrideId).toBe(overrideId);
    expect(Object.isFrozen(multiplied.price.rates)).toBe(true);
    expect(Object.isFrozen(multiplied.price.rates.input_tokens)).toBe(true);
  });

  test("adaptiveRouteProfile caches per (route, snapshot, channel, isStream) and invalidates on reference change", () => {
    const accountId = crypto.randomUUID();
    const snap = makeSnapshot(1, [makeBillingAccount(accountId, 100)], []);
    const adapterId = addBuiltinPlugin(snap, "openai");
    const channel: ChannelRecord = {
      id: crypto.randomUUID(),
      account_id: crypto.randomUUID(),
      name: "primary",
      adapter_version_id: adapterId,
      base_url: "https://provider.example/v1",
      secret_ciphertext: "",
      rpm: 1000,
      concurrency: 100,
      state: "ACTIVE",
      connection_revision: 1,
      verified_connection_revision: 1,
      adapter_config: {},
      routing_policy: {},
      config_revision: 1,
    };
    const route: RouteRecord = {
      id: crypto.randomUUID(),
      model_name: "test-model",
      channel_id: channel.id,
      upstream_model: "gpt-4o",
      operation_allowlist: ["chat"],
      operations: ["chat"],
      priority: 10,
      weight: 100,
      billing_price_id: crypto.randomUUID(),
      cost_version_id: crypto.randomUUID(),
      request_policy: {},
      adapter_overrides: {},
      plugin_pipeline: [],
      retry_policy: {},
      enabled: true,
    };

    const unary1 = adaptiveRouteProfile(snap, channel, route, false);
    const unary2 = adaptiveRouteProfile(snap, channel, route, false);
    const stream1 = adaptiveRouteProfile(snap, channel, route, true);
    const stream2 = adaptiveRouteProfile(snap, channel, route, true);

    expect(unary1).toBeDefined();
    expect(unary2).toBe(unary1);
    expect(stream1).toBeDefined();
    expect(stream2).toBe(stream1);
    expect(unary1).not.toBe(stream1);

    const nextChannel: ChannelRecord = { ...channel, base_url: "https://changed.example/v1" };
    const afterChannelChange = adaptiveRouteProfile(snap, nextChannel, route, false);
    expect(afterChannelChange).toBeDefined();
    expect(afterChannelChange?.revision).not.toBe(unary1?.revision);

    const nextSnap = { ...snap, plugins: new Map(snap.plugins) };
    const afterSnapChange = adaptiveRouteProfile(nextSnap, nextChannel, route, false);
    expect(afterSnapChange).toBeDefined();
    expect(afterSnapChange).not.toBe(afterChannelChange);
    expect(afterSnapChange?.revision).toBe(afterChannelChange?.revision);

    const brokenChannel: ChannelRecord = { ...channel, adapter_version_id: crypto.randomUUID() };
    expect(adaptiveRouteProfile(snap, brokenChannel, route, false)).toBeUndefined();
    expect(adaptiveRouteProfile(snap, brokenChannel, route, false)).toBeUndefined();
  });

  test("InferenceTelemetry attemptDetails avoids cloning and attemptSnapshot preserves immutability across multi-step mutations", () => {
    const telemetry = new InferenceTelemetry(
      {
        config: makeConfig(),
        metrics: new GatewayMetrics(false),
      },
      "chat",
      crypto.randomUUID(),
      parseOrCreateTrace(undefined),
      performance.now(),
    );

    const attemptId = crypto.randomUUID();
    telemetry.beginAttempt(
      "primary",
      crypto.randomUUID(),
      attemptId,
      1,
      performance.now(),
      undefined,
    );
    telemetry.observeAttempt({
      upstream_service_tier: "priority",
      upstream_hosted_tool_calls: 1,
      finish_reasons: [{ index: 0, reason: "stop", category: "stop" }],
      provider_error: { code: "e1", source: "body" },
    });

    expect(telemetry.attemptDetails(attemptId)?.upstream_service_tier).toBe("priority");
    const snap1 = telemetry.attemptSnapshot(attemptId);
    expect(snap1).toBeDefined();
    expect(snap1?.write_version).toBe(1);
    expect(telemetry.attemptSnapshot(attemptId)).toBe(snap1);

    telemetry.observeAttempt({ upstream_status: 200 });
    telemetry.observeAttempt({
      upstream_service_tier: "flex",
      upstream_hosted_tool_calls: 3,
      finish_reasons: [{ index: 1, reason: "length", category: "length" }],
      provider_error: { source: "body", summary: "updated" },
    });

    expect(snap1?.details.upstream_status).toBeUndefined();
    expect(snap1?.details.upstream_service_tier).toBe("priority");
    expect(snap1?.details.upstream_hosted_tool_calls).toBe(1);
    expect(snap1?.details.finish_reasons).toEqual([{ index: 0, reason: "stop", category: "stop" }]);
    expect(snap1?.details.provider_error).toEqual({ code: "e1", source: "body" });

    const snap2 = telemetry.attemptSnapshot(attemptId);
    expect(snap2).toBeDefined();
    expect(snap2?.write_version).toBe(2);
    expect(snap2?.details.upstream_status).toBe(200);
    expect(snap2?.details.upstream_service_tier).toBe("flex");
    expect(snap2?.details.upstream_hosted_tool_calls).toBe(3);
    expect(snap2?.details.finish_reasons).toEqual([
      { index: 0, reason: "stop", category: "stop" },
      { index: 1, reason: "length", category: "length" },
    ]);
    expect(snap2?.details.provider_error).toEqual({
      code: "e1",
      source: "body",
      summary: "updated",
    });
  });
});
