import { createHash } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { GatewayError, publicApiKeyHeaders, publicInferencePath } from "@gateway/contracts";
import type { PlaygroundOperation } from "@gateway/ai/values";
import { requireBillingAccountAccess } from "../auth.ts";
import {
  forwardPlaygroundMultipart,
  forwardPlaygroundRequest,
  playgroundInputSchema,
  playgroundKeySchema,
} from "../playground-proxy.ts";
import { clientApiKeyCreatorRoles, issuePlaygroundKey } from "./api-keys.ts";
import {
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const clientPlaygroundSchema = playgroundInputSchema.extend({
  api_key: playgroundKeySchema.optional(),
});

const recordGenerationSchema = z.strictObject({
  model: z.string().trim().min(1).max(200),
  kind: z.enum(["text", "image", "video", "audio"]),
  operation: z.string().trim().min(1).max(64),
  request_id: z.string().trim().max(128).nullable().optional(),
  task_id: z.string().trim().max(128).nullable().optional(),
  status: z.enum(["queued", "processing", "completed", "failed"]).default("completed"),
  prompt_excerpt: z.string().max(4000).default(""),
  params_json: z.record(z.string(), z.unknown()).default({}),
  assets: z
    .array(
      z.strictObject({
        key: z.string().trim().min(1).max(64),
        content_type: z.string().trim().min(3).max(128),
        data_base64: z.string().min(1).optional(),
        url: z.url().max(2048).optional(),
      }),
    )
    .max(8)
    .default([]),
});

async function ensureSyncedPlaygroundAccount(deps: ConsoleDeps, billingAccountId: string) {
  const [account] = await deps.db<
    Array<{
      gateway_billing_account_id: string;
      desired_revision: number;
      gateway_synced: boolean;
      sync_status: string;
    }>
  >`
    SELECT gateway_billing_account_id, desired_revision, gateway_synced, sync_status
    FROM public.billing_accounts WHERE id = ${billingAccountId} LIMIT 1
  `;
  if (!account) throw new GatewayError(404, "not_found", "Billing account not found");
  if (account.gateway_synced && account.sync_status === "SYNCED") {
    return { id: account.gateway_billing_account_id, revision: account.desired_revision };
  }
  const synced = await deps.sync.admission.ensureBillingAccountSynced(billingAccountId);
  if (!synced.gatewaySynced || synced.syncStatus !== "SYNCED") {
    throw new GatewayError(503, "config_unavailable", "Billing account policy is not synced");
  }
  return { id: synced.gatewayBillingAccountId, revision: synced.desiredRevision };
}

export function createClientPlaygroundRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);

  app.post("/billing-accounts/:billingAccountId/playground/invoke", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      clientApiKeyCreatorRoles,
    );
    const input = await parseJsonBody(c, clientPlaygroundSchema);
    const synced = await ensureSyncedPlaygroundAccount(deps, billingAccountId);
    const apiKey = input.api_key ?? (await issuePlaygroundKey(deps, user, billingAccountId));
    return forwardPlaygroundRequest({
      gatewayPublicUrl: deps.config.gatewayPublicUrl,
      protocol: input.protocol,
      model: input.model,
      apiKey,
      billingAccount: synced,
      body: input.body,
      stream: input.stream,
      signal: c.req.raw.signal,
    });
  });

  app.post("/billing-accounts/:billingAccountId/playground/invoke-multipart", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      clientApiKeyCreatorRoles,
    );
    const protocol = (c.req.query("protocol") ?? "image_edits") as PlaygroundOperation;
    const model = c.req.query("model")?.trim() ?? "";
    if (!model || !["image_edits", "transcription", "translation", "videos"].includes(protocol)) {
      throw new GatewayError(
        400,
        "validation_error",
        "Invalid multipart playground protocol or model",
      );
    }
    const form = await c.req.formData().catch(() => null);
    if (!form) throw new GatewayError(400, "validation_error", "Expected multipart/form-data body");
    const synced = await ensureSyncedPlaygroundAccount(deps, billingAccountId);
    const apiKey = await issuePlaygroundKey(deps, user, billingAccountId);
    return forwardPlaygroundMultipart({
      gatewayPublicUrl: deps.config.gatewayPublicUrl,
      protocol,
      model,
      apiKey,
      billingAccount: synced,
      formData: form,
      signal: c.req.raw.signal,
    });
  });

  app.get("/billing-accounts/:billingAccountId/playground/tasks/:taskId", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    const taskId = c.req.param("taskId").trim();
    if (!taskId || taskId.length > 128)
      throw new GatewayError(400, "validation_error", "Invalid taskId");
    await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      clientApiKeyCreatorRoles,
    );
    const apiKey = await issuePlaygroundKey(deps, user, billingAccountId);
    const base = deps.config.gatewayPublicUrl.replace(/\/+$/, "");
    const path = `${publicInferencePath("videos", "", false)}/${encodeURIComponent(taskId)}`;
    const res = await fetch(`${base}${path}`, {
      headers: publicApiKeyHeaders("videos", apiKey),
      signal: c.req.raw.signal,
    });
    return new Response(res.body, {
      status: res.status,
      headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
    });
  });

  app.post(
    "/billing-accounts/:billingAccountId/playground/tasks/:taskId/cancel",
    auth,
    async (c) => {
      const user = c.get("user");
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const taskId = c.req.param("taskId").trim();
      if (!taskId || taskId.length > 128)
        throw new GatewayError(400, "validation_error", "Invalid taskId");
      await requireBillingAccountAccess(
        deps.orm,
        user.id,
        billingAccountId,
        clientApiKeyCreatorRoles,
      );
      const apiKey = await issuePlaygroundKey(deps, user, billingAccountId);
      const base = deps.config.gatewayPublicUrl.replace(/\/+$/, "");
      const path = `${publicInferencePath("videos", "", false)}/${encodeURIComponent(taskId)}/cancel`;
      const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: publicApiKeyHeaders("videos", apiKey),
        signal: c.req.raw.signal,
      });
      return new Response(res.body, {
        status: res.status,
        headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
      });
    },
  );

  app.get("/billing-accounts/:billingAccountId/playground/media-capabilities", auth, async (c) => {
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await requireBillingAccountAccess(deps.orm, c.get("user").id, billingAccountId);
    return c.json({
      max_reference_bytes: 20_971_520,
      allowed_mime_types: [
        "image/png",
        "image/jpeg",
        "image/webp",
        "audio/mpeg",
        "audio/wav",
        "audio/webm",
        "video/mp4",
      ],
    });
  });

  app.post("/billing-accounts/:billingAccountId/playground/references", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      clientApiKeyCreatorRoles,
    );
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    const model = String(form?.get("model") ?? "general").slice(0, 150);
    const operation = String(form?.get("operation") ?? "edit").slice(0, 64);
    const role = String(form?.get("role") ?? "reference").slice(0, 64);
    if (!(file instanceof File) || file.size <= 0 || file.size > 20_971_520) {
      throw new GatewayError(400, "validation_error", "Reference file is missing or exceeds 20MB");
    }
    const contentType = (file.type || "application/octet-stream")
      .split(";")[0]!
      .trim()
      .toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const id = crypto.randomUUID();
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "reference";
    const storageKey = `playground-refs/${billingAccountId}/${id}-${safeName}`;
    await deps.storage.put(storageKey, bytes, contentType);
    const expiresAt = new Date(Date.now() + 24 * 3600_000);
    await deps.db`
      INSERT INTO public.playground_references (
        id, user_id, billing_account_id, model, operation, role, filename,
        content_type, byte_size, sha256, storage_key, expires_at
      )
      VALUES (
        ${id}, ${user.id}, ${billingAccountId}, ${model}, ${operation}, ${role},
        ${safeName}, ${contentType}, ${bytes.byteLength}, ${sha256}, ${storageKey}, ${expiresAt}
      )
    `;
    return c.json(
      {
        id,
        filename: safeName,
        content_type: contentType,
        byte_size: bytes.byteLength,
        expires_at: expiresAt.toISOString(),
        url: `/api/v1/billing-accounts/${billingAccountId}/playground/references/${id}/content`,
      },
      201,
    );
  });

  app.get(
    "/billing-accounts/:billingAccountId/playground/references/:id/content",
    auth,
    async (c) => {
      const user = c.get("user");
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const id = parseUuid(c.req.param("id"), "id");
      await requireBillingAccountAccess(deps.orm, user.id, billingAccountId);
      const [ref] = await deps.db<
        Array<{ storage_key: string; content_type: string; filename: string }>
      >`
      SELECT storage_key, content_type, filename FROM public.playground_references
      WHERE id = ${id} AND billing_account_id = ${billingAccountId} AND user_id = ${user.id}
        AND expires_at > clock_timestamp()
      LIMIT 1
    `;
      if (!ref) throw new GatewayError(404, "not_found", "Reference not found");
      const obj = await deps.storage.get(ref.storage_key, ref.content_type);
      if (!obj) throw new GatewayError(404, "not_found", "Reference content missing");
      return new Response(new Uint8Array(obj.bytes), {
        headers: {
          "content-type": ref.content_type,
          "x-content-type-options": "nosniff",
          "cache-control": "private, max-age=300",
        },
      });
    },
  );

  app.get("/billing-accounts/:billingAccountId/playground/generations", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await requireBillingAccountAccess(deps.orm, user.id, billingAccountId);
    const { limit, offset } = parseLimitOffset(c, 20, 100);
    const model = c.req.query("model")?.trim() || null;
    const kind = c.req.query("kind")?.trim() || null;
    const items = await deps.db<Array<Record<string, unknown>>>`
      SELECT id, model, kind, operation, request_id, task_id, status, prompt_excerpt,
             params_json, assets_json, created_at, completed_at
      FROM public.playground_generations
      WHERE user_id = ${user.id} AND billing_account_id = ${billingAccountId}
        AND (${model}::text IS NULL OR model = ${model}::text)
        AND (${kind}::text IS NULL OR kind = ${kind}::text)
      ORDER BY created_at DESC, id DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    return c.json({ items, limit, offset });
  });

  app.post("/billing-accounts/:billingAccountId/playground/generations", auth, async (c) => {
    const user = c.get("user");
    const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
    await requireBillingAccountAccess(
      deps.orm,
      user.id,
      billingAccountId,
      clientApiKeyCreatorRoles,
    );
    const body = await parseJsonBody(c, recordGenerationSchema);
    const id = crypto.randomUUID();
    const savedAssets: Array<{
      key: string;
      content_type: string;
      storage_key?: string;
      url?: string;
    }> = [];
    for (const asset of body.assets) {
      if (asset.data_base64) {
        const bytes = new Uint8Array(Buffer.from(asset.data_base64, "base64"));
        const storageKey = `playground-gen/${billingAccountId}/${id}/${asset.key}`;
        await deps.storage.put(storageKey, bytes, asset.content_type);
        savedAssets.push({
          key: asset.key,
          content_type: asset.content_type,
          storage_key: storageKey,
        });
      } else if (asset.url) {
        savedAssets.push({ key: asset.key, content_type: asset.content_type, url: asset.url });
      }
    }
    const [row] = await deps.db<Array<Record<string, unknown>>>`
      INSERT INTO public.playground_generations (
        id, user_id, billing_account_id, model, kind, operation, request_id, task_id,
        status, prompt_excerpt, params_json, assets_json, completed_at
      )
      VALUES (
        ${id}, ${user.id}, ${billingAccountId}, ${body.model}, ${body.kind}, ${body.operation},
        ${body.request_id ?? null}, ${body.task_id ?? null}, ${body.status},
        ${body.prompt_excerpt}, ${JSON.stringify(body.params_json)}::text::jsonb,
        ${JSON.stringify(savedAssets)}::text::jsonb,
        ${body.status === "completed" ? new Date() : null}
      )
      RETURNING id, model, kind, operation, request_id, task_id, status, prompt_excerpt,
                params_json, assets_json, created_at, completed_at
    `;
    return c.json(row, 201);
  });

  app.get(
    "/billing-accounts/:billingAccountId/playground/generations/:generationId/assets/:assetKey/content",
    auth,
    async (c) => {
      const user = c.get("user");
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const generationId = parseUuid(c.req.param("generationId"), "generationId");
      const assetKey = c.req.param("assetKey");
      await requireBillingAccountAccess(deps.orm, user.id, billingAccountId);
      const [row] = await deps.db<
        Array<{ assets_json: Array<{ key: string; content_type: string; storage_key?: string }> }>
      >`
      SELECT assets_json FROM public.playground_generations
      WHERE id = ${generationId} AND user_id = ${user.id} AND billing_account_id = ${billingAccountId}
      LIMIT 1
    `;
      const asset = row?.assets_json?.find((a) => a.key === assetKey);
      if (!asset?.storage_key) throw new GatewayError(404, "not_found", "Asset not found");
      const stored = await deps.storage.get(asset.storage_key, asset.content_type);
      if (!stored) throw new GatewayError(404, "not_found", "Asset content unavailable");
      return new Response(new Uint8Array(stored.bytes), {
        headers: {
          "content-type": asset.content_type,
          "x-content-type-options": "nosniff",
          "cache-control": "private, max-age=3600",
        },
      });
    },
  );

  return app;
}
