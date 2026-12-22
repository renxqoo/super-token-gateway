import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  grantCredit,
  hydrateMemberAllocation,
  refundUsageCharge,
  upsertMemberAllocation,
} from "@gateway/billing";
import { fastUuidV7 } from "@gateway/db";
import { encryptWithKeyring, parseEncryptionKeyring, verifier } from "@gateway/runtime";
import { createCompatibilityHarness, type SeededOrg } from "./harness.ts";

const ENCRYPTION_KEYS_RAW = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-compatibility-pepper";
const keyring = parseEncryptionKeyring(ENCRYPTION_KEYS_RAW);

let h!: Awaited<ReturnType<typeof createCompatibilityHarness>>;
let orgA!: SeededOrg;
let orgB!: SeededOrg;
let videoServer!: ReturnType<typeof Bun.serve>;
let videoSeq = 0;
let slashChAId = "";
let slashChBId = "";

const videoStates = new Map<
  string,
  { status: string; failure_category?: string; error_code?: string; video_url?: string }
>();
const videoCancels = new Set<string>();

beforeAll(async () => {
  h = await createCompatibilityHarness("d5_ecosystem");

  videoServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const segs = url.pathname.split("/").filter(Boolean);
      if (req.method === "POST" && url.pathname === "/v1/videos") {
        const id = `vid_compat_${++videoSeq}`;
        videoStates.set(id, { status: "queued" });
        return Response.json({ id, status: "queued", seconds: "3" });
      }
      if (req.method === "POST" && url.pathname.endsWith("/cancel")) {
        const id = decodeURIComponent(segs[segs.length - 2]!);
        videoCancels.add(id);
        videoStates.set(id, { status: "cancelled" });
        return Response.json({ id, status: "cancelled" });
      }
      if (req.method === "GET" && url.pathname.startsWith("/v1/videos/")) {
        const id = decodeURIComponent(segs[segs.length - 1]!);
        const st = videoStates.get(id);
        if (!st) return Response.json({ error: { message: "not found" } }, { status: 404 });
        return Response.json({ id, ...st });
      }
      return Response.json({ error: { message: "not found" } }, { status: 404 });
    },
  });

  orgA = await h.seedOrg({
    kind: "TEAM",
    currency: "USD",
    topupAtoms: 10_000_000_000n,
    spendLimitAtoms: 5_000_000_000n,
    spendLimitWindow: "LIFETIME",
  });
  orgB = await h.seedOrg({ currency: "USD", topupAtoms: 10_000_000_000n });

  const chA = await h.seedChannel({
    name: "ds-us-zdr",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    routingPolicy: { zdr: true, region: "us-east", tags: ["zdr-tier"] },
    priority: 100,
    keys: [{ label: "k1", secret: "sk-ds-a" }],
  });
  const chB = await h.seedChannel({
    name: "ds-eu-std",
    providerPreset: "openai",
    baseUrlPath: "/openai",
    routingPolicy: { zdr: false, region: "eu-west", tags: ["std-tier"] },
    priority: 50,
    keys: [{ label: "k1", secret: "sk-ds-b" }],
  });
  slashChAId = chA.channelId;
  slashChBId = chB.channelId;

  const dsModel = await h.seedModel({
    publicId: "deepseek/deepseek-flash",
    displayName: "DeepSeek Flash",
    providerFamily: "deepseek",
    capabilities: ["chat"],
    routes: [
      { channelId: slashChAId, priority: 100 },
      { channelId: slashChBId, priority: 50 },
    ],
    supplierRatesUsd: { input: "1.00", output: "2.00" },
    customerRatesUsd: { input: "2.00", output: "4.00" },
  });
  await h.db`
    UPDATE public.models
    SET allowed_operations = ARRAY['chat']
    WHERE id = ${dsModel.modelId}::uuid
  `;

  const unpricedId = fastUuidV7();
  await h.db`
    INSERT INTO public.models (
      id, public_id, display_name, provider_family, capabilities, allowed_operations,
      context_window, max_output_tokens
    )
    VALUES (
      ${unpricedId}::uuid, 'unpriced-beta', 'Unpriced Beta', 'openai',
      ARRAY['chat'], ARRAY['chat'], 32000, 4096
    )
  `;

  const vidChId = fastUuidV7();
  const vidKeyId = fastUuidV7();
  await h.db`
    INSERT INTO public.channels (id, name, provider_preset, base_url, routing_policy, priority, weight)
    VALUES (
      ${vidChId}::uuid, 'video-compat-ch', 'openai',
      ${`http://127.0.0.1:${videoServer.port}`}, '{}'::jsonb, 100, 100
    )
  `;
  await h.db`
    INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint, weight)
    VALUES (
      ${vidKeyId}::uuid, ${vidChId}::uuid, 'vk1',
      ${encryptWithKeyring("sk-vid-compat", keyring, `channel_key:${vidChId}:${vidKeyId}`)},
      '...mpat', 100
    )
  `;
  const vidModelId = fastUuidV7();
  await h.db`
    INSERT INTO public.models (
      id, public_id, display_name, provider_family, capabilities, allowed_operations,
      context_window, max_output_tokens
    )
    VALUES (
      ${vidModelId}::uuid, 'sora-compat', 'Sora Compat', 'openai',
      ARRAY['videos'], ARRAY['videos'], 16000, 4096
    )
  `;
  await h.db`
    INSERT INTO public.model_routes (id, model_id, channel_id, upstream_model_id, priority, weight)
    VALUES (${fastUuidV7()}::uuid, ${vidModelId}::uuid, ${vidChId}::uuid, 'sora-compat', 100, 100)
  `;
  await h.db`
    INSERT INTO public.price_versions (
      id, model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
      version, effective_from, source, source_digest
    )
    VALUES
      (
        ${fastUuidV7()}::uuid, ${vidModelId}::uuid, 'videos', 'SUPPLIER', 'USD', 'PROVIDER_USAGE',
        ${h.db.json({ video_seconds: { numerator: "200000000", denominator: "1" } })},
        '{}'::jsonb, '{}'::jsonb, 1, '2026-01-01T00:00:00Z'::timestamptz, 'MANUAL',
        ${"a".repeat(64)}
      ),
      (
        ${fastUuidV7()}::uuid, ${vidModelId}::uuid, 'videos', 'CUSTOMER', 'USD', 'PROVIDER_USAGE',
        ${h.db.json({ video_seconds: { numerator: "300000000", denominator: "1" } })},
        '{}'::jsonb, '{}'::jsonb, 1, '2026-01-01T00:00:00Z'::timestamptz, 'MANUAL',
        ${"b".repeat(64)}
      )
  `;

  await h.reloadCatalog();
});

afterAll(async () => {
  videoServer?.stop(true);
  await h?.stop();
});

describe("D5: OpenRouter Ecosystem Endpoints & Async Video Lifecycle", () => {
  test("1. GET /v1/models returns allowed_operations and org-currency pricing summary (null when unpriced)", async () => {
    const res = await fetch(`${h.gatewayBaseUrl}/v1/models`, {
      headers: { authorization: `Bearer ${orgA.rawKey}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      object: string;
      data: {
        id: string;
        allowed_operations: string[];
        pricing: { currency: string; prompt: string; completion: string } | null;
      }[];
    };
    expect(body.object).toBe("list");
    const ds = body.data.find((m) => m.id === "deepseek/deepseek-flash");
    expect(ds?.allowed_operations).toEqual(["chat"]);
    expect(ds?.pricing?.currency).toBe("USD");
    expect(ds?.pricing?.prompt).toBe("0.000002");
    expect(ds?.pricing?.completion).toBe("0.000004");

    const unpriced = body.data.find((m) => m.id === "unpriced-beta");
    expect(unpriced?.allowed_operations).toEqual(["chat"]);
    expect(unpriced?.pricing).toBeNull();
  });

  test("2. GET /v1/models/:id supports slash IDs and enforces allowed_models", async () => {
    const res = await fetch(`${h.gatewayBaseUrl}/v1/models/deepseek/deepseek-flash`, {
      headers: { authorization: `Bearer ${orgA.rawKey}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; allowed_operations: string[] };
    expect(body.id).toBe("deepseek/deepseek-flash");
    expect(body.allowed_operations).toEqual(["chat"]);

    const restricted = await h.seedOrg({ allowedModels: ["sora-compat"] });
    const denied = await fetch(`${h.gatewayBaseUrl}/v1/models/deepseek/deepseek-flash`, {
      headers: { authorization: `Bearer ${restricted.rawKey}` },
    });
    expect(denied.status).toBe(404);
  });

  test("3. GET /v1/models/:id/endpoints handles slash and URL-encoded IDs and excludes DRAINING channels", async () => {
    const rawRes = await fetch(`${h.gatewayBaseUrl}/v1/models/deepseek/deepseek-flash/endpoints`, {
      headers: { authorization: `Bearer ${orgA.rawKey}` },
    });
    expect(rawRes.status).toBe(200);
    const rawBody = (await rawRes.json()) as {
      data: {
        id: string;
        name: string;
        endpoints: {
          provider_name: string;
          tag: string;
          zdr: boolean;
          data_collection: string;
          region: string | null;
          supported_operations: string[];
          pricing: { currency: string } | null;
        }[];
      };
    };
    expect(rawBody.data.id).toBe("deepseek/deepseek-flash");
    expect(rawBody.data.endpoints).toHaveLength(2);
    const zdrEp = rawBody.data.endpoints.find((e) => e.provider_name === "ds-us-zdr");
    expect(zdrEp?.tag).toBe("zdr-tier");
    expect(zdrEp?.zdr).toBe(true);
    expect(zdrEp?.data_collection).toBe("deny");
    expect(zdrEp?.region).toBe("us-east");
    expect(zdrEp?.supported_operations).toEqual(["chat"]);
    expect(zdrEp?.pricing?.currency).toBe("USD");

    const encodedRes = await fetch(
      `${h.gatewayBaseUrl}/v1/models/${encodeURIComponent("deepseek/deepseek-flash")}/endpoints`,
      { headers: { authorization: `Bearer ${orgA.rawKey}` } },
    );
    expect(encodedRes.status).toBe(200);

    await h.db`
      INSERT INTO public.channel_runtime_overrides (channel_id, forced_status, expires_at)
      VALUES (${slashChBId}::uuid, 'DRAINING', now() + interval '1 hour')
      ON CONFLICT (channel_id) DO UPDATE SET forced_status = 'DRAINING'
    `;
    await h.reloadCatalog();
    const filtered = await fetch(
      `${h.gatewayBaseUrl}/v1/models/deepseek/deepseek-flash/endpoints`,
      { headers: { authorization: `Bearer ${orgA.rawKey}` } },
    );
    expect(filtered.status).toBe(200);
    const filteredJson = (await filtered.json()) as {
      data: { endpoints: { provider_name: string }[] };
    };
    expect(filteredJson.data.endpoints.map((e) => e.provider_name)).toEqual(["ds-us-zdr"]);

    await h.db`DELETE FROM public.channel_runtime_overrides WHERE channel_id = ${slashChBId}::uuid`;
    await h.reloadCatalog();
  });

  test("4. GET /v1/key and GET /v1/auth/key return identical live spend, tags, and enterprise member remaining", async () => {
    const memberUserId = fastUuidV7();
    const memberKeyId = fastUuidV7();
    const rawMemberKey = `sk-member-${fastUuidV7().slice(-8)}`;
    await h.db`
      INSERT INTO public.users (id, email, name)
      VALUES (${memberUserId}::uuid, ${`member-${memberUserId.slice(-6)}@example.test`}, 'Member M')
    `;
    await h.db`
      INSERT INTO public.org_members (organization_id, user_id, role)
      VALUES (${orgA.orgId}::uuid, ${memberUserId}::uuid, 'MEMBER')
    `;
    await upsertMemberAllocation(h.db, h.quotaGuard, {
      organizationId: orgA.orgId,
      userId: memberUserId,
      allocatedAtoms: 2_000_000_000n,
    });
    await h.db`
      UPDATE public.enterprise_member_allocations
      SET spent_atoms = 350000000, allocation_version = allocation_version + 1
      WHERE organization_id = ${orgA.orgId}::uuid
        AND user_id = ${memberUserId}::uuid
        AND revoked_at IS NULL
    `;
    const memberSnap = await hydrateMemberAllocation(h.db, orgA.orgId, memberUserId);
    await h.quotaGuard.syncMemberAllocation(memberSnap);
    await h.db`
      INSERT INTO public.api_keys (
        id, organization_id, member_user_id, name, key_prefix, key_hash, tags,
        spend_limit_atoms, spend_limit_window
      )
      VALUES (
        ${memberKeyId}::uuid, ${orgA.orgId}::uuid, ${memberUserId}::uuid,
        'member-key', ${rawMemberKey.slice(0, 12)}, ${verifier(rawMemberKey, KEY_PEPPER)},
        ARRAY['eng', 'ci'], 1500000000, 'LIFETIME'
      )
    `;

    const r1 = await fetch(`${h.gatewayBaseUrl}/v1/key`, {
      headers: { authorization: `Bearer ${rawMemberKey}` },
    });
    const r2 = await fetch(`${h.gatewayBaseUrl}/v1/auth/key`, {
      headers: { authorization: `Bearer ${rawMemberKey}` },
    });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const b1 = (await r1.json()) as { data: Record<string, unknown> };
    const b2 = (await r2.json()) as { data: Record<string, unknown> };
    expect(b1.data).toEqual(b2.data);
    expect(b1.data.label).toBe("member-key");
    expect(b1.data.tags).toEqual(["eng", "ci"]);
    expect(b1.data.member_user_id).toBe(memberUserId);
    expect(b1.data.member_remaining_atoms).toBe("1650000000");
    expect(b1.data.limit_atoms).toBe("1500000000");
    expect(b1.data.limit_remaining_atoms).toBe("1500000000");
  });

  test("5. GET /v1/credits matches PG/Redis across topup, grant, spend, and refund with 0 drift", async () => {
    const org = await h.seedOrg({ currency: "USD", topupAtoms: 1_000_000_000n });
    await grantCredit(h.db, h.quotaGuard, {
      organizationId: org.orgId,
      source: "ADMIN_GRANT",
      amountAtoms: 500_000_000n,
      idempotencyKey: `d5-grant-${org.orgId}`,
    });

    const chat = await h.postJson(
      "/v1/chat/completions",
      { model: "deepseek/deepseek-flash", messages: [{ role: "user", content: "hi" }] },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(chat.status).toBe(200);
    await chat.arrayBuffer();
    const charge = await h.waitForChargeByRequestId(chat.headers.get("x-request-id")!);
    const cost = BigInt(charge.customer_cost_atoms);
    expect(cost).toBeGreaterThan(0n);

    const beforeRef = await fetch(`${h.gatewayBaseUrl}/v1/credits`, {
      headers: { authorization: `Bearer ${org.rawKey}` },
    });
    expect(beforeRef.status).toBe(200);
    const beforeData = ((await beforeRef.json()) as { data: Record<string, unknown> }).data;
    expect(BigInt(String(beforeData.total_credits_atoms))).toBe(1_500_000_000n);
    expect(BigInt(String(beforeData.total_usage_atoms))).toBe(cost);
    expect(BigInt(String(beforeData.available_atoms))).toBe(1_500_000_000n - cost);

    await refundUsageCharge(h.db, h.quotaGuard, {
      chargeId: charge.id,
      amountAtoms: cost,
      idempotencyKey: `d5-ref-${charge.id}`,
      reason: "test refund",
    });

    const afterRef = await fetch(`${h.gatewayBaseUrl}/v1/credits`, {
      headers: { authorization: `Bearer ${org.rawKey}` },
    });
    expect(afterRef.status).toBe(200);
    const afterData = ((await afterRef.json()) as { data: Record<string, unknown> }).data;
    expect(BigInt(String(afterData.total_usage_atoms))).toBe(0n);
    expect(BigInt(String(afterData.available_atoms))).toBe(1_500_000_000n);
    await h.assertConserved();
  });

  test("6. GET /v1/generation and /v1/generations/:id align on unary + streaming responses and isolate cross-org with 404", async () => {
    const unaryRes = await h.postJson(
      "/v1/chat/completions",
      { model: "deepseek/deepseek-flash", messages: [{ role: "user", content: "unary" }] },
      { auth: { kind: "bearer", key: orgA.rawKey } },
    );
    expect(unaryRes.status).toBe(200);
    const unaryBody = (await unaryRes.json()) as { id: string };
    const unaryReqId = unaryRes.headers.get("x-request-id")!;
    const unaryCharge = await h.waitForChargeByRequestId(unaryReqId);

    const g1 = await fetch(`${h.gatewayBaseUrl}/v1/generation?id=${unaryReqId}`, {
      headers: { authorization: `Bearer ${orgA.rawKey}` },
    });
    expect(g1.status).toBe(200);
    const g1Json = (await g1.json()) as { data: { total_cost_atoms: string; response_id: string } };
    expect(g1Json.data.total_cost_atoms).toBe(unaryCharge.customer_cost_atoms);
    expect(g1Json.data.response_id).toBe(unaryBody.id);

    const streamRes = await h.postJson(
      "/v1/chat/completions",
      {
        model: "deepseek/deepseek-flash",
        stream: true,
        messages: [{ role: "user", content: "stream" }],
      },
      { auth: { kind: "bearer", key: orgA.rawKey } },
    );
    expect(streamRes.status).toBe(200);
    await streamRes.text();
    const streamReqId = streamRes.headers.get("x-request-id")!;
    const streamCharge = await h.waitForChargeByRequestId(streamReqId);

    const gStream = await fetch(`${h.gatewayBaseUrl}/v1/generation?id=${streamReqId}`, {
      headers: { authorization: `Bearer ${orgA.rawKey}` },
    });
    expect(gStream.status).toBe(200);
    const gStreamJson = (await gStream.json()) as {
      data: { total_cost_atoms: string; response_id: string | null };
    };
    expect(gStreamJson.data.total_cost_atoms).toBe(streamCharge.customer_cost_atoms);
    if (gStreamJson.data.response_id) {
      const gByResp = await fetch(
        `${h.gatewayBaseUrl}/v1/generations/${encodeURIComponent(gStreamJson.data.response_id)}`,
        { headers: { authorization: `Bearer ${orgA.rawKey}` } },
      );
      expect(gByResp.status).toBe(200);
    }

    const cross = await fetch(`${h.gatewayBaseUrl}/v1/generation?id=${unaryReqId}`, {
      headers: { authorization: `Bearer ${orgB.rawKey}` },
    });
    expect(cross.status).toBe(404);
  });

  test("7. POST /v1/videos persists async_tasks row and returns normalized platform task id", async () => {
    const res = await h.postJson(
      "/v1/videos",
      { model: "sora-compat", prompt: "sunset beach", seconds: 3 },
      { auth: { kind: "bearer", key: orgA.rawKey } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      id: string;
      object: string;
      status: string;
      model: string;
      charge_id: string;
    };
    expect(body.id.startsWith("task_")).toBe(true);
    expect(body.object).toBe("video.task");
    expect(body.status).toBe("QUEUED");
    expect(body.model).toBe("sora-compat");
    expect(body.charge_id).toBeTruthy();

    const [row] = await h.db<{ id: string; upstream_task_id: string }[]>`
      SELECT id, upstream_task_id FROM public.async_tasks WHERE id = ${body.id.slice(5)}::uuid
    `;
    expect(row?.id).toBe(body.id.slice(5));
    expect(row?.upstream_task_id.startsWith("vid_compat_")).toBe(true);

    const charge = await h.waitForChargeByRequestId(res.headers.get("x-request-id")!);
    expect(BigInt(charge.customer_cost_atoms)).toBe(900_000_000n);
  });

  test("8. GET /v1/videos lists org-scoped tasks with status/model filters and pagination", async () => {
    const org = await h.seedOrg({ currency: "USD", topupAtoms: 5_000_000_000n });
    const createdIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await h.postJson(
        "/v1/videos",
        { model: "sora-compat", prompt: `clip-${i}`, seconds: 3 },
        { auth: { kind: "bearer", key: org.rawKey } },
      );
      expect(r.status).toBe(200);
      const b = (await r.json()) as { id: string };
      createdIds.push(b.id);
    }

    const page1 = await fetch(
      `${h.gatewayBaseUrl}/v1/videos?status=QUEUED&model=sora-compat&limit=2&offset=0`,
      { headers: { authorization: `Bearer ${org.rawKey}` } },
    );
    expect(page1.status).toBe(200);
    const p1Json = (await page1.json()) as {
      object: string;
      data: { id: string }[];
      total: number;
    };
    expect(p1Json.object).toBe("list");
    expect(p1Json.total).toBe(3);
    expect(p1Json.data).toHaveLength(2);

    const otherOrgList = await fetch(`${h.gatewayBaseUrl}/v1/videos`, {
      headers: { authorization: `Bearer ${orgB.rawKey}` },
    });
    expect(otherOrgList.status).toBe(200);
    const otherJson = (await otherOrgList.json()) as { data: { id: string }[] };
    for (const id of createdIds) {
      expect(otherJson.data.some((row) => row.id === id)).toBe(false);
    }
  });

  test("9. GET /v1/videos/:taskId polls upstream into SUCCEEDED and rejects cross-org with 404", async () => {
    const createRes = await h.postJson(
      "/v1/videos",
      { model: "sora-compat", prompt: "ocean wave", seconds: 3 },
      { auth: { kind: "bearer", key: orgA.rawKey } },
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string };
    const [taskRow] = await h.db<{ upstream_task_id: string }[]>`
      SELECT upstream_task_id FROM public.async_tasks WHERE id = ${created.id.slice(5)}::uuid
    `;

    videoStates.set(taskRow!.upstream_task_id, {
      status: "completed",
      video_url: "https://cdn.example.test/v.mp4",
    });

    const cross = await fetch(`${h.gatewayBaseUrl}/v1/videos/${created.id}`, {
      headers: { authorization: `Bearer ${orgB.rawKey}` },
    });
    expect(cross.status).toBe(404);

    const poll = await fetch(`${h.gatewayBaseUrl}/v1/videos/${created.id}`, {
      headers: { authorization: `Bearer ${orgA.rawKey}` },
    });
    expect(poll.status).toBe(200);
    const polled = (await poll.json()) as {
      status: string;
      refund_eligibility: string;
      completed_at: string | null;
    };
    expect(polled.status).toBe("SUCCEEDED");
    expect(polled.refund_eligibility).toBe("NOT_APPLICABLE");
    expect(polled.completed_at).toBeTruthy();
  });

  test("10. POST /v1/videos/:taskId/cancel cancels upstream and denies refund", async () => {
    const createRes = await h.postJson(
      "/v1/videos",
      { model: "sora-compat", prompt: "cancel me", seconds: 3 },
      { auth: { kind: "bearer", key: orgA.rawKey } },
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string; charge_id: string };
    const [taskRow] = await h.db<{ upstream_task_id: string }[]>`
      SELECT upstream_task_id FROM public.async_tasks WHERE id = ${created.id.slice(5)}::uuid
    `;

    const cancel = await fetch(`${h.gatewayBaseUrl}/v1/videos/${created.id}/cancel`, {
      method: "POST",
      headers: { authorization: `Bearer ${orgA.rawKey}` },
    });
    expect(cancel.status).toBe(200);
    const body = (await cancel.json()) as {
      status: string;
      user_cancelled: boolean;
      refund_eligibility: string;
    };
    expect(body.status).toBe("CANCELLED");
    expect(body.user_cancelled).toBe(true);
    expect(body.refund_eligibility).toBe("DENIED_USER_CANCELLED");
    expect(videoCancels.has(taskRow!.upstream_task_id)).toBe(true);
    await h.assertConserved();
  });

  test("11. GET /v1/videos/:taskId immediately auto-refunds upstream UPSTREAM_SYSTEM failure with conservation intact", async () => {
    const org = await h.seedOrg({ currency: "USD", topupAtoms: 1_000_000_000n });
    const createRes = await h.postJson(
      "/v1/videos",
      { model: "sora-compat", prompt: "gpu crash", seconds: 3 },
      { auth: { kind: "bearer", key: org.rawKey } },
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { id: string };
    const [taskRow] = await h.db<{ upstream_task_id: string }[]>`
      SELECT upstream_task_id FROM public.async_tasks WHERE id = ${created.id.slice(5)}::uuid
    `;
    await h.gateway.deps.settlementBatcher.drain();
    expect(await h.getWalletCashAtoms(org.orgId)).toBe(100_000_000n);

    videoStates.set(taskRow!.upstream_task_id, {
      status: "failed",
      failure_category: "UPSTREAM_SYSTEM",
    });

    const poll = await fetch(`${h.gatewayBaseUrl}/v1/videos/${created.id}`, {
      headers: { authorization: `Bearer ${org.rawKey}` },
    });
    expect(poll.status).toBe(200);
    const polled = (await poll.json()) as {
      status: string;
      failure_category: string;
      refund_eligibility: string;
      refund_tx_id: string | null;
    };
    expect(polled.status).toBe("FAILED");
    expect(polled.failure_category).toBe("UPSTREAM_SYSTEM");
    expect(polled.refund_eligibility).toBe("AUTO_REFUNDED");
    expect(polled.refund_tx_id).toBeTruthy();
    expect(await h.getWalletCashAtoms(org.orgId)).toBe(1_000_000_000n);
    await h.assertConserved();
  });
});
