import type { Hono, Context } from "hono";
import type { SQL } from "bun";
import { GatewayError, object } from "@gateway/contracts";
import { formatAtomsToDecimal, type Operation } from "@gateway/kernel";
import {
  createInferenceRequestLogReader,
  getApiKeySpend,
  type ConfigSnapshot,
  type ModelRecord,
  type PriceVersionRecord,
  type createLedgerQueries,
} from "@gateway/ledger";
import { estimateRequestTokens, formatProtocolError, parseClientJson } from "@gateway/protocol";
import { canRouteMatchCurrency } from "./pricing.ts";
import { authenticateRequest, currentSnapshot } from "./inference/auth.ts";
import { readRequestBytesBounded, utf8FatalDecoder } from "./inference/body.ts";
import { parseOpenRouterModelSuffix } from "./inference/routing-extensions.ts";
import { peerOf } from "./public-inference.ts";
import type { ProxyDependencies } from "./inference/types.ts";

type PublicMetadataDeps = {
  db: SQL;
  queries: ReturnType<typeof createLedgerQueries>;
  proxyDeps: ProxyDependencies;
};

const MODEL_CREATED_EPOCH = 1_704_067_200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function decimalPerUnit(
  price: PriceVersionRecord,
  dimension:
    | "input_tokens"
    | "output_tokens"
    | "cached_input_tokens"
    | "cache_write_tokens"
    | "requests"
    | "images",
): string | null {
  const rate = price.rates[dimension];
  if (!rate) return null;
  const denom = BigInt(rate.denominator);
  if (denom <= 0n) return null;
  const num = BigInt(rate.numerator);
  if (num === 0n) return "0";
  const scaled = (num * 1_000_000n) / denom;
  if (scaled === 0n) {
    const decimal = Number(num) / Number(denom) / 1e18;
    return Number.isFinite(decimal) ? decimal.toFixed(18).replace(/\.?0+$/, "") : "0";
  }
  const intAtoms = num / denom;
  if (intAtoms > 0n) return formatAtomsToDecimal(intAtoms.toString());
  const decimal = Number(num) / Number(denom) / 1e18;
  return Number.isFinite(decimal) ? decimal.toFixed(18).replace(/\.?0+$/, "") : "0";
}

function routableRoutesForKey(
  snap: ConfigSnapshot,
  proxyDeps: ProxyDependencies,
  model: ModelRecord,
  key: { models: readonly string[]; operations: readonly string[] },
  currency: string,
) {
  if (!model.enabled) return [];
  if (key.models.length > 0 && !key.models.includes(model.name)) return [];
  const routes = snap.routesByModel.get(model.name);
  if (!routes || routes.length === 0) return [];
  const out: Array<{
    route: (typeof routes)[number];
    channel: NonNullable<ReturnType<typeof snap.channels.get>>;
    billingPrice: PriceVersionRecord;
  }> = [];
  for (const route of routes) {
    if (!route.enabled) continue;
    const channel = snap.channels.get(route.channel_id);
    if (!channel || !channel.enabled) continue;
    const account = snap.accounts.get(channel.account_id);
    if (!account || account.state !== "ACTIVE") continue;
    if (snap.revokedPlugins.size > 0 && proxyDeps.snapshot.pluginSignal(route, channel).aborted) {
      continue;
    }
    const billingPrice = snap.prices.get(route.billing_price_id);
    const costPrice = snap.prices.get(route.cost_version_id);
    if (!billingPrice || !costPrice) continue;
    const matchedOp = route.operations.find(
      (op) =>
        model.operations.includes(op) &&
        (key.operations.length === 0 || key.operations.includes(op)) &&
        canRouteMatchCurrency(snap, billingPrice.currency, currency, model.name, op),
    );
    if (!matchedOp) continue;
    out.push({ route, channel, billingPrice });
  }
  out.sort((a, b) => b.route.priority - a.route.priority);
  return out;
}

function buildPublicModelObject(model: ModelRecord, price: PriceVersionRecord) {
  const inputModalities: string[] = [];
  const outputModalities: string[] = [];
  const isConv = model.operations.some(
    (op) => op === "chat" || op === "responses" || op === "messages" || op === "gemini",
  );
  if (
    isConv ||
    model.operations.includes("completions") ||
    model.operations.includes("embeddings") ||
    model.operations.includes("rerank") ||
    model.operations.includes("moderations")
  ) {
    inputModalities.push("text");
  }
  if (isConv || model.operations.includes("completions")) {
    outputModalities.push("text");
  }
  if (isConv || model.operations.includes("image_edits")) {
    inputModalities.push("image");
  }
  if (model.operations.includes("images")) {
    if (!inputModalities.includes("text")) inputModalities.push("text");
    outputModalities.push("image");
  }
  if (model.operations.includes("image_edits")) {
    if (!outputModalities.includes("image")) outputModalities.push("image");
  }
  if (model.operations.includes("transcription") || model.operations.includes("translation")) {
    inputModalities.push("audio");
    if (!outputModalities.includes("text")) outputModalities.push("text");
  }
  if (model.operations.includes("speech") || model.operations.includes("music")) {
    if (!inputModalities.includes("text")) inputModalities.push("text");
    outputModalities.push("audio");
  }
  if (model.operations.includes("videos")) {
    if (!inputModalities.includes("text")) inputModalities.push("text");
    outputModalities.push("video");
  }
  const supportedParameters = isConv
    ? [
        "temperature",
        "top_p",
        "max_tokens",
        "stop",
        "stream",
        "tools",
        "tool_choice",
        "response_format",
        "reasoning_effort",
        "provider",
        "models",
        "transforms",
        "usage",
      ]
    : ["input"];
  return {
    id: model.name,
    object: "model",
    created: MODEL_CREATED_EPOCH,
    owned_by: "gateway",
    operations: model.operations,
    context_length: Math.max(128_000, model.max_output_tokens * 4),
    max_output_tokens: model.max_output_tokens,
    pricing: {
      currency: price.currency,
      prompt: decimalPerUnit(price, "input_tokens"),
      completion: decimalPerUnit(price, "output_tokens"),
      cached_input: decimalPerUnit(price, "cached_input_tokens"),
      cache_write: decimalPerUnit(price, "cache_write_tokens"),
      request: decimalPerUnit(price, "requests"),
      image: decimalPerUnit(price, "images"),
    },
    architecture: {
      input_modalities: inputModalities,
      output_modalities: outputModalities,
    },
    top_provider: {
      max_completion_tokens: model.max_output_tokens,
    },
    supported_parameters: supportedParameters,
  };
}

async function authenticatePublicMetadata(
  c: Context,
  proxyDeps: ProxyDependencies,
  operation?: Operation,
) {
  const snap = currentSnapshot(proxyDeps.snapshot);
  const auth = authenticateRequest(
    c,
    snap,
    proxyDeps.config,
    operation,
    peerOf(c),
    proxyDeps.state,
  );
  const check = proxyDeps.checkConsoleAdmission(auth.billingAccount, auth.key);
  if (check) await check;
  return { snap, ...auth };
}

function metadataErrorResponse(c: Context, operation: Operation, err: unknown) {
  const requestId = crypto.randomUUID();
  const status = err instanceof GatewayError ? err.status : 500;
  const code = err instanceof GatewayError ? err.code : "internal_error";
  const message = err instanceof GatewayError ? err.message : "Internal gateway error";
  return c.json(formatProtocolError(operation, status, code, message, requestId), status as 400, {
    "x-request-id": requestId,
  });
}

async function countRequestTokens(
  c: Context,
  proxyDeps: ProxyDependencies,
  operation: "messages" | "responses" | "gemini",
  overrideModel?: string,
) {
  try {
    const { snap, key } = await authenticatePublicMetadata(c, proxyDeps, operation);
    const rawBytes = await readRequestBytesBounded(
      c.req.raw,
      proxyDeps.config.maxBodyBytes,
      Math.min(proxyDeps.config.attemptTimeoutMs, 15_000),
      proxyDeps.state.deadlines,
      () => false,
      () => {},
    );
    let rawText: string;
    try {
      rawText = utf8FatalDecoder.decode(rawBytes);
    } catch {
      throw new GatewayError(400, "invalid_request", "Request body must be valid UTF-8");
    }
    const parsed = object(parseClientJson(rawText));
    const rawModel = overrideModel ?? (typeof parsed.model === "string" ? parsed.model.trim() : "");
    if (!rawModel) {
      throw new GatewayError(400, "invalid_request", "Missing model");
    }
    const { modelName } = parseOpenRouterModelSuffix(rawModel, snap);
    if (key.models.length > 0 && !key.models.includes(modelName)) {
      throw new GatewayError(403, "model_not_allowed", "API key cannot access this model");
    }
    const model = snap.models.get(modelName);
    if (!model || !model.enabled || !model.operations.includes(operation)) {
      throw new GatewayError(404, "model_not_found", "Model or operation is unavailable");
    }
    const tokens = estimateRequestTokens(operation, parsed);
    if (operation === "gemini") {
      return c.json({ totalTokens: tokens });
    }
    if (operation === "responses") {
      return c.json({ object: "response.input_tokens", input_tokens: tokens });
    }
    return c.json({ input_tokens: tokens });
  } catch (err) {
    return metadataErrorResponse(c, operation, err);
  }
}

export function handleGeminiCountTokens(
  c: Context,
  proxyDeps: ProxyDependencies,
  modelName: string,
) {
  return countRequestTokens(c, proxyDeps, "gemini", modelName);
}

export function registerPublicMetadataRoutes(publicApp: Hono, deps: PublicMetadataDeps) {
  const { db, queries, proxyDeps } = deps;
  const logReader = createInferenceRequestLogReader(db);

  publicApp.get("/v1/models", async (c) => {
    try {
      const { snap, key, billingAccount } = await authenticatePublicMetadata(c, proxyDeps);
      const data = [];
      for (const model of snap.models.values()) {
        const routes = routableRoutesForKey(snap, proxyDeps, model, key, billingAccount.currency);
        if (routes.length === 0) continue;
        data.push(buildPublicModelObject(model, routes[0]!.billingPrice));
      }
      return c.json({ object: "list", data });
    } catch (err) {
      return metadataErrorResponse(c, "chat", err);
    }
  });

  publicApp.get("/v1/models/*", async (c) => {
    try {
      const { snap, key, billingAccount } = await authenticatePublicMetadata(c, proxyDeps);
      const pathname = new URL(c.req.raw.url).pathname;
      const tail = pathname.slice("/v1/models/".length);
      const isEndpoints = tail.endsWith("/endpoints");
      const rawModelSegment = isEndpoints ? tail.slice(0, -"/endpoints".length) : tail;
      const modelName = decodeURIComponent(rawModelSegment).replace(/\/+$/, "");
      if (!modelName) {
        throw new GatewayError(404, "model_not_found", "Model not found");
      }
      const model = snap.models.get(modelName);
      if (!model) {
        throw new GatewayError(404, "model_not_found", "Model not found");
      }
      const routes = routableRoutesForKey(snap, proxyDeps, model, key, billingAccount.currency);
      if (routes.length === 0) {
        throw new GatewayError(404, "model_not_found", "Model not available for this API key");
      }
      if (!isEndpoints) {
        return c.json(buildPublicModelObject(model, routes[0]!.billingPrice));
      }
      const healthMap = new Map(proxyDeps.router.snapshot().map((item) => [item.channel_id, item]));
      return c.json({
        data: {
          id: model.name,
          name: model.name,
          operations: model.operations,
          endpoints: routes.map(({ route, channel, billingPrice }) => {
            const h = healthMap.get(channel.id);
            return {
              route_id: route.id,
              channel_id: channel.id,
              provider_name: channel.name,
              provider_kind: channel.kind,
              upstream_model: route.upstream_model,
              operations: route.operations,
              priority: route.priority,
              weight: route.weight,
              status: h?.state ?? "CLOSED",
              ewma_latency_ms: h?.ewma_latency_ms ?? null,
              ewma_tokens_per_sec: h?.ewma_tokens_per_sec ?? null,
              zdr: channel.routing_policy?.zdr === true,
              data_collection:
                typeof channel.routing_policy?.data_collection === "string"
                  ? channel.routing_policy.data_collection
                  : channel.routing_policy?.zdr === true
                    ? "deny"
                    : "allow",
              quantization:
                typeof channel.routing_policy?.quantization === "string"
                  ? channel.routing_policy.quantization
                  : null,
              pricing: {
                currency: billingPrice.currency,
                prompt: decimalPerUnit(billingPrice, "input_tokens"),
                completion: decimalPerUnit(billingPrice, "output_tokens"),
                cached_input: decimalPerUnit(billingPrice, "cached_input_tokens"),
                request: decimalPerUnit(billingPrice, "requests"),
              },
            };
          }),
        },
      });
    } catch (err) {
      return metadataErrorResponse(c, "chat", err);
    }
  });

  const handleKeyInfo = async (c: Context) => {
    try {
      const { key, billingAccount } = await authenticatePublicMetadata(c, proxyDeps);
      const spend = await getApiKeySpend(db, key.id);
      const spentAtoms = spend?.spent_atoms ?? "0";
      const reservedAtoms = spend?.reserved_atoms ?? "0";
      const limitAtoms = key.spend_limit_atoms;
      const remainingAtoms =
        limitAtoms !== null
          ? (() => {
              const rem = BigInt(limitAtoms) - BigInt(spentAtoms) - BigInt(reservedAtoms);
              return (rem > 0n ? rem : 0n).toString();
            })()
          : null;
      return c.json({
        data: {
          id: key.id,
          label: key.name,
          key_prefix: key.prefix,
          role: key.role,
          enabled: key.enabled,
          models: key.models,
          operations: key.operations,
          tags: key.tags ?? [],
          expires_at: key.expires_at,
          currency: billingAccount.currency,
          spend_limit_atoms: limitAtoms,
          spend_limit_decimal: limitAtoms !== null ? formatAtomsToDecimal(limitAtoms) : null,
          spend_limit_window: key.spend_limit_window,
          spent_atoms: spentAtoms,
          spent_decimal: formatAtomsToDecimal(spentAtoms),
          reserved_atoms: reservedAtoms,
          reserved_decimal: formatAtomsToDecimal(reservedAtoms),
          remaining_atoms: remainingAtoms,
          remaining_decimal: remainingAtoms !== null ? formatAtomsToDecimal(remainingAtoms) : null,
          rate_limit: {
            rpm: key.rpm ?? billingAccount.rpm,
            tpm: key.tpm ?? billingAccount.tpm,
            concurrency: billingAccount.concurrency,
          },
        },
      });
    } catch (err) {
      return metadataErrorResponse(c, "chat", err);
    }
  };

  publicApp.get("/v1/key", handleKeyInfo);
  publicApp.get("/v1/auth/key", handleKeyInfo);

  publicApp.get("/v1/credits", async (c) => {
    try {
      const { billingAccount } = await authenticatePublicMetadata(c, proxyDeps);
      const wallet = await proxyDeps.ledger.getWallet(billingAccount.id, billingAccount.currency);
      const availableAtoms = wallet?.available_atoms ?? "0";
      const reservedAtoms = wallet?.reserved_atoms ?? "0";
      const spentAtoms = wallet?.spent_atoms ?? "0";
      const creditLimitAtoms = wallet?.credit_limit_atoms ?? "0";
      const creditReservedAtoms = wallet?.credit_reserved_atoms ?? "0";
      const debtAtoms = wallet?.debt_atoms ?? "0";
      const availableCreditBig =
        BigInt(creditLimitAtoms) - BigInt(creditReservedAtoms) - BigInt(debtAtoms);
      const availableCreditAtoms = (availableCreditBig > 0n ? availableCreditBig : 0n).toString();
      return c.json({
        data: {
          currency: billingAccount.currency,
          total_credits_atoms: availableAtoms,
          total_credits_decimal: formatAtomsToDecimal(availableAtoms),
          reserved_atoms: reservedAtoms,
          reserved_decimal: formatAtomsToDecimal(reservedAtoms),
          spent_atoms: spentAtoms,
          spent_decimal: formatAtomsToDecimal(spentAtoms),
          credit_limit_atoms: creditLimitAtoms,
          credit_limit_decimal: formatAtomsToDecimal(creditLimitAtoms),
          available_credit_atoms: availableCreditAtoms,
          available_credit_decimal: formatAtomsToDecimal(availableCreditAtoms),
          debt_atoms: debtAtoms,
          debt_decimal: formatAtomsToDecimal(debtAtoms),
          frozen: Boolean(wallet?.manual_frozen || wallet?.evidence_disputed),
        },
      });
    } catch (err) {
      return metadataErrorResponse(c, "chat", err);
    }
  });

  const handleGenerationLookup = async (c: Context, rawId: string | undefined) => {
    try {
      const { key, billingAccount } = await authenticatePublicMetadata(c, proxyDeps);
      const inputId = rawId?.trim() ?? "";
      if (!inputId || inputId.length > 200) {
        throw new GatewayError(400, "invalid_request", "Missing generation id");
      }
      const strippedGen =
        inputId.startsWith("gen_") && UUID_RE.test(inputId.slice(4)) ? inputId.slice(4) : null;
      const logEntry = await logReader
        .findByResponseOrRequestId(strippedGen ?? inputId, billingAccount.id)
        .catch(() => null);
      const resolvedUuid =
        logEntry?.billing_request_id ??
        logEntry?.request_id ??
        strippedGen ??
        (UUID_RE.test(inputId) ? inputId : null);
      if (!resolvedUuid) {
        throw new GatewayError(404, "not_found", "Generation not found");
      }
      const details = await queries.getRequestBilling(resolvedUuid);
      const hold = details.hold;
      const charge = details.charge;
      const ownerAccountId = charge?.billingAccountId ?? hold?.billingAccountId;
      if (!ownerAccountId || ownerAccountId !== billingAccount.id) {
        throw new GatewayError(404, "not_found", "Generation not found");
      }
      const ownerMemberId = hold?.enterpriseMemberId ?? logEntry?.enterprise_member_id ?? null;
      if (
        key.role !== "ADMIN" &&
        key.enterprise_member_id &&
        ownerMemberId &&
        ownerMemberId !== key.enterprise_member_id
      ) {
        throw new GatewayError(404, "not_found", "Generation not found");
      }
      const usage = (charge?.usage ?? {}) as Record<string, string | undefined>;
      const totalCostAtoms = charge?.customerAtoms ?? hold?.heldAtoms ?? "0";
      const totalCostDecimal = formatAtomsToDecimal(totalCostAtoms);
      const currency = charge?.currency ?? billingAccount.currency;
      const createdAt = charge?.createdAt ?? hold?.createdAt ?? null;
      return c.json({
        data: {
          id: resolvedUuid,
          response_id: logEntry?.response_id ?? null,
          model: charge?.model ?? hold?.model ?? null,
          provider_name: logEntry?.channel ?? null,
          operation: charge?.operation ?? hold?.operation ?? null,
          status: charge?.outcome ?? hold?.state ?? "UNKNOWN",
          latency_ms: logEntry?.duration_ms ?? null,
          tokens_prompt: Number(usage.input_tokens ?? 0),
          tokens_completion: Number(usage.output_tokens ?? 0),
          tokens_cached: Number(usage.cached_input_tokens ?? 0),
          tokens_reasoning: Number(usage.reasoning_tokens ?? 0),
          total_cost: Number(totalCostDecimal),
          total_cost_atoms: totalCostAtoms,
          total_cost_decimal: totalCostDecimal,
          currency,
          app_referer: logEntry?.app_referer ?? null,
          app_title: logEntry?.app_title ?? null,
          tags: logEntry?.tags ?? [],
          created_at: createdAt,
        },
      });
    } catch (err) {
      return metadataErrorResponse(c, "chat", err);
    }
  };

  publicApp.get("/v1/generation", (c) => handleGenerationLookup(c, c.req.query("id")));
  publicApp.get("/v1/generations/:id", (c) => handleGenerationLookup(c, c.req.param("id")));

  publicApp.post("/v1/messages/count_tokens", (c) => countRequestTokens(c, proxyDeps, "messages"));
  publicApp.post("/v1/responses/input_tokens", (c) =>
    countRequestTokens(c, proxyDeps, "responses"),
  );
}
