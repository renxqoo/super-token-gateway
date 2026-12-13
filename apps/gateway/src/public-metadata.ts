import { publicRequestLog } from "./inference-request-log.ts";
import type { Hono, Context } from "hono";
import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import { object, type Operation, ModelError } from "@gateway/ai/values";
import { formatAtomsToDecimal } from "@gateway/kernel";
import {
  createInferenceRequestLogReader,
  getApiKeySpend,
  type ModelRecord,
  type PriceVersionRecord,
  type createLedgerQueries,
} from "@gateway/ledger";
import {
  encodeTokenCount,
  estimateRequestTokens,
  formatProtocolError,
  parseClientJson,
  planDeclarativeRequest,
  resolveOutputReservationBounds,
  validateMeterableContext,
} from "@gateway/ai";
import { routableModelEndpoints } from "./model-endpoints.ts";
import { authenticateRequest, currentSnapshot, peerOf } from "./inference/auth.ts";
import { readRequestBytesBounded, utf8FatalDecoder } from "./inference/body.ts";
import {
  applyMiddleOutTransform,
  bodyForModel,
  parseOpenRouterModelSuffix,
  stripRoutingExtensionFields,
} from "./inference/routing-extensions.ts";
import { routeBinding } from "./inference/provider-binding.ts";
import { countPinnedTokenizerInput } from "./inference/tokenizer-binding.ts";
import { countProviderInput } from "./inference/provider-token-count.ts";
import { DEFAULT_OMITTED_MAX_OUTPUT_TOKENS } from "./config.ts";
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
    context_length: model.context_length ?? null,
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
  const requestLog = publicRequestLog(c.req.raw);
  if (requestLog) {
    requestLog.identity = {
      billingAccountId: auth.billingAccount.id,
      apiKeyId: auth.key.id,
      memberId: auth.key.enterprise_member_id ?? null,
    };
  }
  const check = proxyDeps.checkConsoleAdmission(auth.billingAccount, auth.key);
  if (check) await check;
  return { snap, ...auth };
}

function metadataErrorResponse(c: Context, operation: Operation, err: unknown) {
  const requestLog = publicRequestLog(c.req.raw);
  const requestId = requestLog?.id ?? crypto.randomUUID();
  const status = err instanceof ModelError ? err.status : 500;
  const code = err instanceof ModelError ? err.code : "internal_error";
  const message = err instanceof ModelError ? err.message : "Internal gateway error";
  if (requestLog) requestLog.error = { code, message };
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
    const { snap, key, billingAccount } = await authenticatePublicMetadata(c, proxyDeps, operation);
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
    const parsedModel = parseOpenRouterModelSuffix(rawModel, snap);
    const { modelName } = parsedModel;
    if (key.models.length > 0 && !key.models.includes(modelName)) {
      throw new GatewayError(403, "model_not_allowed", "API key cannot access this model");
    }
    const model = snap.models.get(modelName);
    if (!model || !model.enabled || !model.operations.includes(operation)) {
      throw new GatewayError(404, "model_not_found", "Model or operation is unavailable");
    }
    validateMeterableContext(parsed, operation);
    const field =
      operation === "gemini" ? "contents" : operation === "messages" ? "messages" : "input";
    const content = parsed[field];
    if (
      !(Array.isArray(content) && content.length > 0) &&
      !(operation === "responses" && typeof content === "string")
    )
      throw new ModelError(400, "invalid_request", `Missing or invalid ${field}`);
    const candidates = routableModelEndpoints(snap, proxyDeps.snapshot, model, {
      key,
      billingAccount,
      operation,
    });
    const eligible = candidates.length === 1 ? candidates[0] : undefined;
    let routeCount: number | undefined;
    let countSource = "client-estimate";
    if (
      eligible &&
      parsed.provider === undefined &&
      parsed.models === undefined &&
      parsed.route === undefined &&
      !proxyDeps.pluginEngine.hasActiveHook(
        "on_request",
        eligible.route.plugin_pipeline,
        snap.plugins,
      )
    ) {
      const { route, channel } = eligible;
      const binding = routeBinding(snap, channel, route);
      if (
        binding?.resolved.kind === "DECLARATIVE" &&
        (binding.overrides.tokenCount || route.adapter_overrides?.tokenizer?.mode === "billing")
      ) {
        const clientBody = bodyForModel(
          stripRoutingExtensionFields(applyMiddleOutTransform(operation, parsed)),
          operation,
          parsedModel,
        );
        const { outputBound } = resolveOutputReservationBounds(
          clientBody,
          operation,
          model.max_output_tokens,
          proxyDeps.config.defaultOmittedMaxOutputTokens ?? DEFAULT_OMITTED_MAX_OUTPUT_TOKENS,
        );
        try {
          const request = planDeclarativeRequest({
            binding,
            operation,
            clientBody,
            isStream: clientBody.stream === true,
            outputBound,
            estimateInputTokens: true,
            meteredValidation: {
              allowPricedAttributes: true,
              allowPricedHostedTools: true,
              allowPricedServiceTier: true,
            },
            signer: { staticHeader: () => null, sign: async () => {} },
          });
          const signal = AbortSignal.any([
            c.req.raw.signal,
            proxyDeps.snapshot.pluginSignal(route, channel),
          ]);
          if (request?.tokenCount)
            routeCount = await countProviderInput(proxyDeps, channel, request, signal);
          if (routeCount !== undefined) {
            countSource = "upstream-native";
          } else {
            routeCount = await countPinnedTokenizerInput(
              proxyDeps,
              snap,
              route,
              request,
              billingAccount.id,
              signal,
            );
            if (routeCount !== undefined) countSource = "route-tokenizer";
          }
        } catch (error) {
          if (!(error instanceof ModelError) || c.req.raw.signal.aborted) throw error;
        }
      }
    }
    return c.json(
      encodeTokenCount(operation, routeCount ?? estimateRequestTokens(operation, parsed)),
      200,
      { "x-gateway-token-count-source": countSource },
    );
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
        const routes = routableModelEndpoints(snap, proxyDeps.snapshot, model, {
          key,
          billingAccount,
        });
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
      const routes = routableModelEndpoints(snap, proxyDeps.snapshot, model, {
        key,
        billingAccount,
      });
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
              adapter_name: snap.plugins.get(channel.adapter_version_id)?.name ?? null,
              upstream_model: route.upstream_model,
              operations: route.operations,
              priority: route.priority,
              weight: route.weight,
              status: h?.state ?? "CLOSED",
              ewma_latency_ms: h?.ewma_latency_ms ?? null,
              ewma_tokens_per_sec: h?.ewma_tokens_per_sec ?? null,
              latency_p50_ms: h?.latency_p50_ms ?? null,
              latency_p95_ms: h?.latency_p95_ms ?? null,
              tps_p50: h?.tps_p50 ?? null,
              tps_p90: h?.tps_p90 ?? null,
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
      const { key, billingAccount } = await authenticatePublicMetadata(c, proxyDeps);
      if (key.enterprise_member_id) {
        const balance = await proxyDeps.ledger.getEnterpriseBalance(
          billingAccount.id,
          key.enterprise_member_id,
        );
        return c.json({
          data: {
            currency: billingAccount.currency,
            total_credits_atoms: balance.member_available_atoms,
            total_credits_decimal: formatAtomsToDecimal(balance.member_available_atoms),
            reserved_atoms: balance.member_reserved_atoms,
            reserved_decimal: formatAtomsToDecimal(balance.member_reserved_atoms),
            spent_atoms: balance.member_spent_atoms,
            spent_decimal: formatAtomsToDecimal(balance.member_spent_atoms),
          },
        });
      }
      const wallet = await proxyDeps.ledger.getWallet(billingAccount.id, billingAccount.currency);
      const availableAtoms = wallet?.available_atoms ?? "0";
      const reservedAtoms = wallet?.reserved_atoms ?? "0";
      const spentAtoms = wallet?.spent_atoms ?? "0";
      const creditLimitAtoms = wallet?.credit_limit_atoms ?? "0";
      const creditReservedAtoms = wallet?.credit_reserved_atoms ?? "0";
      const debtAtoms = wallet?.debt_atoms ?? "0";
      const frozen = Boolean(
        wallet?.freeze_reason || wallet?.manual_frozen || wallet?.evidence_disputed,
      );
      const availableCreditBig =
        !frozen && BigInt(availableAtoms) > 0n && BigInt(debtAtoms) === 0n
          ? BigInt(creditLimitAtoms) - BigInt(creditReservedAtoms)
          : 0n;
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
          frozen,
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
      const deliveredId = rawId && rawId.length <= 200 ? rawId : inputId;
      if (!deliveredId || deliveredId.length > 200) {
        throw new GatewayError(400, "invalid_request", "Missing generation id");
      }
      const strippedGen =
        inputId.startsWith("gen_") && UUID_RE.test(inputId.slice(4)) ? inputId.slice(4) : null;
      const fallbackId = strippedGen ?? inputId;
      const lookup = (id: string) =>
        logReader.findByResponseOrRequestId(id, billingAccount.id).catch(() => null);
      const logEntry =
        (await lookup(deliveredId)) ??
        (fallbackId && fallbackId !== deliveredId ? await lookup(fallbackId) : null);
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
      const ownerMemberId = hold ? hold.enterpriseMemberId : logEntry?.enterprise_member_id;
      if (key.enterprise_member_id && ownerMemberId !== key.enterprise_member_id) {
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
          latency_ms: typeof logEntry?.status !== "number" ? null : logEntry.duration_ms,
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
