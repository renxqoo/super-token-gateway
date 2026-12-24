import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { expectJson, rat } from "./v6-console-test-harness.ts";
import { createFormulaPricingFixture } from "./v6-formula-pricing-fixture.ts";

let f!: Awaited<ReturnType<typeof createFormulaPricingFixture>>;

beforeAll(async () => {
  f = await createFormulaPricingFixture();
});

afterAll(async () => {
  await f?.stop();
});

describe("V11 Formula & Multi-Resource Pricing End-to-End Acceptance (V11-6..V11-11)", () => {
  test("V11-6: Cost-Plus anchors to baseline SUPPLIER card + FX and isolates customer price from 0.8x fallback channel discount", async () => {
    await expectJson(
      await f.adminReq("POST", "/admin/v1/fx-rates", {
        base_currency: "USD",
        quote_currency: "CNY",
        rate_numerator: "725",
        rate_denominator: "100",
        effective_from: "2026-02-01T00:00:00Z",
      }),
      201,
    );

    const modelId = await f.createModelWithRoutes({
      publicId: "v11-cost-plus-model",
      includeFallback: true,
      maxOutputTokens: 65_536,
    });

    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "chat",
        side: "SUPPLIER",
        currency: "USD",
        rates: {
          input_tokens: rat("2000", "1"),
          output_tokens: rat("8000", "1"),
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "CNY",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "cost_plus",
            expr: "supplier_cost * 1.20 + 0.0001",
          },
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );
    await f.refreshGateway();

    const { orgId, rawKey } = await f.createFundedOrgAndKey("CNY", 50_000_000_000n);

    f.setChatConfig({ promptTokens: 100_000, completionTokens: 50_000, failPrimary503: false });
    const resPrimary = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "v11-cost-plus-model",
        max_tokens: 60_000,
        messages: [{ role: "user", content: "hello primary" }],
      }),
    });
    expect(resPrimary.status).toBe(200);
    const bodyPrimary = (await resPrimary.json()) as {
      choices: { message: { content: string } }[];
    };
    expect(bodyPrimary.choices[0]?.message.content).toBe("ok:primary");

    f.setChatConfig({ promptTokens: 100_000, completionTokens: 50_000, failPrimary503: true });
    const resFallback = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "v11-cost-plus-model",
        max_tokens: 60_000,
        messages: [{ role: "user", content: "hello fallback" }],
      }),
    });
    expect(resFallback.status).toBe(200);
    const bodyFallback = (await resFallback.json()) as {
      choices: { message: { content: string } }[];
    };
    expect(bodyFallback.choices[0]?.message.content).toBe("ok:fallback");

    const charges = await f.db<
      {
        channel_id: string;
        customer_cost_atoms: string;
        supplier_cost_usd_atoms: string;
      }[]
    >`
      SELECT channel_id::text, customer_cost_atoms::text, supplier_cost_usd_atoms::text
      FROM public.usage_charges
      WHERE organization_id = ${orgId}::uuid
      ORDER BY created_at ASC, id ASC
    `;
    expect(charges).toHaveLength(2);
    expect(charges[0]!.channel_id).toBe(f.primaryChannelId);
    expect(charges[1]!.channel_id).toBe(f.fallbackChannelId);
    expect(BigInt(charges[0]!.customer_cost_atoms)).toBe(5_220_100_000n);
    expect(BigInt(charges[1]!.customer_cost_atoms)).toBe(5_220_100_000n);
    expect(BigInt(charges[0]!.supplier_cost_usd_atoms)).toBe(600_000_000n);
    expect(BigInt(charges[1]!.supplier_cost_usd_atoms)).toBe(480_000_000n);

    f.setChatConfig({ promptTokens: 100_000, completionTokens: 50_000, failPrimary503: false });
    await f.assertConserved();
  });

  test("V11-7: Custom request & response extractors enforce ceiling reservation (402) and exact unary settlement with I1-I6=0", async () => {
    const modelId = await f.createModelWithRoutes({
      publicId: "v11-custom-meter",
      maxOutputTokens: 65_536,
    });

    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "expression",
            expr: "compute_fee = custom.compute_seconds * 0.05; priority_fee = custom.priority_weight * 0.01; token_fee = input_tokens / 1e6 * 1 + output_tokens / 1e6 * 2; compute_fee + priority_fee + token_fee",
            custom_extractors: [
              {
                name: "priority_weight",
                source: "request",
                path: "metadata.priority_weight",
                default_value: "1",
              },
              {
                name: "compute_seconds",
                source: "response",
                path: "usage.compute_seconds",
                default_value: "0",
                ceiling: "20",
              },
            ],
          },
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );
    await f.refreshGateway();

    const poor = await f.createFundedOrgAndKey("USD", 500_000_000n);
    const rejected = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${poor.rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "v11-custom-meter",
        max_tokens: 1_000,
        metadata: { priority_weight: 3 },
        messages: [{ role: "user", content: "insufficient for ceiling" }],
      }),
    });
    expect(rejected.status).toBe(402);

    const rich = await f.createFundedOrgAndKey("USD", 5_000_000_000n);
    f.setChatConfig({
      promptTokens: 100_000,
      completionTokens: 50_000,
      computeSeconds: 4,
    });
    const okRes = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rich.rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "v11-custom-meter",
        max_tokens: 50_000,
        metadata: { priority_weight: 3 },
        messages: [{ role: "user", content: "exact custom metering" }],
      }),
    });
    expect(okRes.status).toBe(200);

    const [charge] = await f.db<{ customer_cost_atoms: string }[]>`
      SELECT customer_cost_atoms::text
      FROM public.usage_charges
      WHERE organization_id = ${rich.orgId}::uuid
    `;
    expect(BigInt(charge!.customer_cost_atoms)).toBe(430_000_000n);

    const [wallet] = await f.db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${rich.orgId}::uuid
    `;
    expect(BigInt(wallet!.cash_atoms)).toBe(4_570_000_000n);
    await f.assertConserved();
  });

  test("V11-8: Video async calibration refunds 10s->6s under 10-way concurrent poll idempotently and surcharges 5s->8s with I1-I6=0", async () => {
    const modelId = await f.createModelWithRoutes({
      publicId: "v11-video-cal",
      capabilities: ["video"],
    });

    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelId,
        operation: "videos",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "expression",
            expr: 'video_seconds * if(attrs.resolution == "1080p", 0.20, 0.10)',
            async_calibrate: true,
          },
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );
    await f.refreshGateway();

    const refundOrg = await f.createFundedOrgAndKey("USD", 10_000_000_000n);
    const submitRefund = await expectJson<{ id: string; status: string }>(
      await fetch(`${f.gatewayOrigin}/v1/videos`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${refundOrg.rawKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "v11-video-cal",
          prompt: "ocean sunset",
          seconds: 10,
          resolution: "1080p",
        }),
      }),
      200,
    );

    const [refundTaskRow] = await f.db<
      { id: string; upstream_task_id: string; charge_id: string }[]
    >`
      SELECT id::text, upstream_task_id, charge_id::text
      FROM public.async_tasks
      WHERE organization_id = ${refundOrg.orgId}::uuid
    `;
    expect(refundTaskRow?.upstream_task_id).toBeTruthy();

    const [initCharge] = await f.db<{ customer_cost_atoms: string }[]>`
      SELECT customer_cost_atoms::text FROM public.usage_charges WHERE id = ${refundTaskRow!.charge_id}::uuid
    `;
    expect(BigInt(initCharge!.customer_cost_atoms)).toBe(2_000_000_000n);

    f.videoTasks.set(refundTaskRow!.upstream_task_id, {
      status: "completed",
      seconds: 6,
      resolution: "1080p",
    });

    const concurrentPolls = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(`${f.gatewayOrigin}/v1/videos/${submitRefund.id}`, {
          headers: { authorization: `Bearer ${refundOrg.rawKey}` },
        }).then(async (r) => ({ status: r.status, body: (await r.json()) as { status: string } })),
      ),
    );
    for (const p of concurrentPolls) {
      expect(p.status).toBe(200);
      expect(p.body.status).toBe("SUCCEEDED");
    }

    const refundTxs = await f.db<{ cash_delta_atoms: string }[]>`
      SELECT cash_delta_atoms::text
      FROM public.wallet_transactions
      WHERE organization_id = ${refundOrg.orgId}::uuid AND kind = 'CHARGE_REFUND'
    `;
    expect(refundTxs).toHaveLength(1);
    expect(BigInt(refundTxs[0]!.cash_delta_atoms)).toBe(800_000_000n);

    const [afterRefundCharge] = await f.db<{ refunded_atoms: string }[]>`
      SELECT refunded_atoms::text FROM public.usage_charges WHERE id = ${refundTaskRow!.charge_id}::uuid
    `;
    expect(BigInt(afterRefundCharge!.refunded_atoms)).toBe(800_000_000n);

    const [refundTaskAfter] = await f.db<
      { result_json: { billing_calibration?: { status: string } } }[]
    >`
      SELECT result_json FROM public.async_tasks WHERE id = ${refundTaskRow!.id}::uuid
    `;
    expect(refundTaskAfter?.result_json?.billing_calibration?.status).toBe("REFUNDED");

    const surchargeOrg = await f.createFundedOrgAndKey("USD", 10_000_000_000n);
    const submitSurcharge = await expectJson<{ id: string }>(
      await fetch(`${f.gatewayOrigin}/v1/videos`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${surchargeOrg.rawKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "v11-video-cal",
          prompt: "mountain sunrise",
          seconds: 5,
          resolution: "1080p",
        }),
      }),
      200,
    );

    const [surTaskRow] = await f.db<{ id: string; upstream_task_id: string }[]>`
      SELECT id::text, upstream_task_id
      FROM public.async_tasks
      WHERE organization_id = ${surchargeOrg.orgId}::uuid
    `;
    f.videoTasks.set(surTaskRow!.upstream_task_id, {
      status: "completed",
      seconds: 8,
      resolution: "1080p",
    });

    await expectJson(
      await fetch(`${f.gatewayOrigin}/v1/videos/${submitSurcharge.id}`, {
        headers: { authorization: `Bearer ${surchargeOrg.rawKey}` },
      }),
      200,
    );
    await expectJson(
      await fetch(`${f.gatewayOrigin}/v1/videos/${submitSurcharge.id}`, {
        headers: { authorization: `Bearer ${surchargeOrg.rawKey}` },
      }),
      200,
    );

    const surCharges = await f.db<{ customer_cost_atoms: string }[]>`
      SELECT customer_cost_atoms::text
      FROM public.usage_charges
      WHERE organization_id = ${surchargeOrg.orgId}::uuid
      ORDER BY created_at ASC, id ASC
    `;
    expect(surCharges).toHaveLength(2);
    expect(BigInt(surCharges[0]!.customer_cost_atoms)).toBe(1_000_000_000n);
    expect(BigInt(surCharges[1]!.customer_cost_atoms)).toBe(600_000_000n);

    const [surWallet] = await f.db<{ cash_atoms: string }[]>`
      SELECT cash_atoms::text FROM public.wallets WHERE organization_id = ${surchargeOrg.orgId}::uuid
    `;
    expect(BigInt(surWallet!.cash_atoms)).toBe(8_400_000_000n);

    const [surTaskAfter] = await f.db<
      { result_json: { billing_calibration?: { status: string } } }[]
    >`
      SELECT result_json FROM public.async_tasks WHERE id = ${surTaskRow!.id}::uuid
    `;
    expect(surTaskAfter?.result_json?.billing_calibration?.status).toBe("SURCHARGED");

    await f.assertConserved();
  });

  test("V11-9: Save-time guardrails reject negative/under-reserving/missing-supplier formulas (400) and detect negative margin (422 + override)", async () => {
    const noSupModelId = await f.createModelWithRoutes({ publicId: "v11-no-supplier" });
    const withSupModelId = await f.createModelWithRoutes({ publicId: "v11-guardrail-model" });

    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: withSupModelId,
        operation: "chat",
        side: "SUPPLIER",
        currency: "USD",
        rates: {
          input_tokens: rat("2000", "1"),
          output_tokens: rat("8000", "1"),
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    const negRes = await expectJson<{ error: { code: string } }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: withSupModelId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "expression",
            expr: "input_tokens / 1e6 * 1 - 10",
          },
        },
      }),
      400,
    );
    expect(negRes.error.code).toBe("validation_error");

    const underRes = await expectJson<{ error: { code: string } }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: withSupModelId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "expression",
            expr: "input_tokens / 1e6 * 10 + output_tokens / 1e6 * 20",
            reserve_expr: "0.000001",
          },
        },
      }),
      400,
    );
    expect(underRes.error.code).toBe("validation_error");

    const missingSupRes = await expectJson<{ error: { code: string } }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: noSupModelId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "cost_plus",
            expr: "supplier_cost * 1.20",
          },
        },
      }),
      400,
    );
    expect(missingSupRes.error.code).toBe("validation_error");

    const negMargin = await expectJson<{ error: { code: string } }>(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: withSupModelId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "cost_plus",
            expr: "supplier_cost * 0.80",
          },
        },
      }),
      422,
    );
    expect(negMargin.error.code).toBe("negative_margin_detected");

    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: withSupModelId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "cost_plus",
            expr: "supplier_cost * 0.80",
          },
        },
        allow_negative_margin: true,
      }),
      201,
    );
  });

  test("V11-10 & V11-11: GET /v1/models display rates + preview / simulate / live gateway settlement 0-atoms parity", async () => {
    const modelExplicitId = await f.createModelWithRoutes({
      publicId: "v11-parity-explicit",
      maxOutputTokens: 65_536,
    });
    const modelDerivedId = await f.createModelWithRoutes({ publicId: "v11-parity-derived" });

    const parityFormula = {
      version: 1 as const,
      mode: "expression" as const,
      expr: "base = 0.002; in_cost = input_tokens / 1e6 * 2.5; out_cost = output_tokens / 1e6 * 9.5; cache_cost = cached_input_tokens / 1e6 * 0.5; base + in_cost + out_cost + cache_cost",
      display_summary: {
        prompt: "2.5",
        completion: "9.5",
      },
    };

    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelExplicitId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: { formula: parityFormula },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );

    await expectJson(
      await f.adminReq("POST", "/admin/v1/pricing/versions", {
        model_id: modelDerivedId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        rates: {},
        pricing_spec: {
          formula: {
            version: 1,
            mode: "expression",
            expr: "input_tokens / 1e6 * 3.0 + output_tokens / 1e6 * 12.0",
          },
        },
        effective_from: "2026-01-01T00:00:00Z",
      }),
      201,
    );
    await f.refreshGateway();

    const { orgId, rawKey } = await f.createFundedOrgAndKey("USD", 10_000_000_000n);

    const modelsRes = await expectJson<{
      data: { id: string; pricing?: { prompt?: string; completion?: string } }[];
    }>(
      await fetch(`${f.gatewayOrigin}/v1/models`, {
        headers: { authorization: `Bearer ${rawKey}` },
      }),
      200,
    );
    const explicitModel = modelsRes.data.find((m) => m.id === "v11-parity-explicit");
    const derivedModel = modelsRes.data.find((m) => m.id === "v11-parity-derived");
    expect(explicitModel?.pricing?.prompt).toBe("0.0000025");
    expect(explicitModel?.pricing?.completion).toBe("0.0000095");
    expect(derivedModel?.pricing?.prompt).toBe("0.000003");
    expect(derivedModel?.pricing?.completion).toBe("0.000012");

    const previewRes = await expectJson<{
      valid: boolean;
      samples: { label: string; actual_atoms: string; reserve_atoms: string }[];
    }>(
      await f.adminReq("POST", "/admin/v1/pricing/formula/preview", {
        model_id: modelExplicitId,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        formula: parityFormula,
        probes: [
          {
            label: "parity-case",
            usage: {
              input_tokens: "100000",
              output_tokens: "50000",
              cached_input_tokens: "20000",
            },
            estimated_input_tokens: 120_000,
            output_bound: 50_000,
          },
        ],
      }),
      200,
    );
    expect(previewRes.valid).toBe(true);
    const previewAtoms = BigInt(previewRes.samples[0]!.actual_atoms);

    const simRes = await expectJson<{
      customer: { total_atoms: string; components: { curve: string }[] };
    }>(
      await f.adminReq("POST", "/admin/v1/pricing/simulate", {
        model: "v11-parity-explicit",
        operation: "chat",
        currency: "USD",
        usage: {
          input_tokens: "100000",
          output_tokens: "50000",
          cached_input_tokens: "20000",
        },
      }),
      200,
    );
    const simAtoms = BigInt(simRes.customer.total_atoms);
    expect(simRes.customer.components.some((c) => c.curve === "FORMULA")).toBe(true);

    f.setChatConfig({
      promptTokens: 120_000,
      completionTokens: 50_000,
      cachedTokens: 20_000,
    });
    const liveRes = await fetch(`${f.gatewayOrigin}/v1/chat/completions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${rawKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "v11-parity-explicit",
        max_tokens: 50_000,
        messages: [{ role: "user", content: "parity check" }],
      }),
    });
    expect(liveRes.status).toBe(200);

    const [liveCharge] = await f.db<{ customer_cost_atoms: string }[]>`
      SELECT customer_cost_atoms::text
      FROM public.usage_charges
      WHERE organization_id = ${orgId}::uuid
    `;
    const liveAtoms = BigInt(liveCharge!.customer_cost_atoms);

    expect(previewAtoms).toBe(737_000_000n);
    expect(simAtoms).toBe(737_000_000n);
    expect(liveAtoms).toBe(737_000_000n);
    await f.assertConserved();
  });
});
