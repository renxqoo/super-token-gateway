import type { Hono, Context } from "hono";
import type { SQL } from "bun";
import { GatewayError, object } from "@gateway/contracts";
import { formatAtomsToDecimal, type Operation } from "@gateway/kernel";
import {
  getApiKeySpend,
  type ConfigSnapshot,
  type ModelRecord,
  type PriceVersionRecord,
  type createLedgerQueries,
} from "@gateway/ledger";
import { formatProtocolError, parseClientJson, requestCharacters } from "@gateway/protocol";
import { canRouteMatchCurrency } from "./pricing.ts";
import { authenticateRequest, currentSnapshot } from "./inference/auth.ts";
import { peerOf } from "./public-inference.ts";
import type { ProxyDependencies } from "./inference/types.ts";

type PublicMetadataDeps = {
  db: SQL;
  queries: ReturnType<typeof createLedgerQueries>;
  proxyDeps: ProxyDependencies;
};

function decimalPerUnit(
  price: PriceVersionRecord,
  dimension: "input_tokens" | "output_tokens" | "cached_input_tokens",
): string | null {
  const rate = price.rates[dimension];
  if (!rate) return null;
  const denom = BigInt(rate.denominator);
  if (denom <= 0n) return null;
  const atoms = BigInt(rate.numerator) / denom;
  return formatAtomsToDecimal(atoms.toString());
}

function isRoutableModelForKey(
  snap: ConfigSnapshot,
  proxyDeps: ProxyDependencies,
  model: ModelRecord,
  key: { models: readonly string[]; operations: readonly string[] },
  currency: string,
): PriceVersionRecord | null {
  if (!model.enabled) return null;
  if (key.models.length > 0 && !key.models.includes(model.name)) return null;
  const routes = snap.routesByModel.get(model.name);
  if (!routes || routes.length === 0) return null;
  let primaryPrice: PriceVersionRecord | null = null;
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
    if (!primaryPrice) primaryPrice = billingPrice;
  }
  return primaryPrice;
}

function buildPublicModelObject(model: ModelRecord, price: PriceVersionRecord) {
  const inputModalities: string[] = ["text"];
  const outputModalities: string[] = ["text"];
  if (model.operations.includes("images") || model.operations.includes("image_edits")) {
    inputModalities.push("image");
    outputModalities.push("image");
  }
  if (
    model.operations.includes("transcription") ||
    model.operations.includes("translation") ||
    model.operations.includes("speech")
  ) {
    inputModalities.push("audio");
    outputModalities.push("audio");
  }
  if (model.operations.includes("videos")) outputModalities.push("video");
  const supportedParameters = model.operations.some(
    (op) => op === "chat" || op === "responses" || op === "messages" || op === "gemini",
  )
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
      ]
    : ["input"];
  return {
    id: model.name,
    object: "model",
    created: Math.floor(Date.now() / 1000),
    owned_by: "gateway",
    operations: model.operations,
    max_output_tokens: model.max_output_tokens,
    pricing: {
      currency: price.currency,
      prompt: decimalPerUnit(price, "input_tokens"),
      completion: decimalPerUnit(price, "output_tokens"),
      cached_input: decimalPerUnit(price, "cached_input_tokens"),
    },
    architecture: {
      input_modalities: inputModalities,
      output_modalities: outputModalities,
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
    const rawText = await c.req.text();
    const parsed = object(parseClientJson(rawText));
    const modelName =
      overrideModel ?? (typeof parsed.model === "string" ? parsed.model.trim() : "");
    if (!modelName) {
      throw new GatewayError(400, "invalid_request", "Missing model");
    }
    if (key.models.length > 0 && !key.models.includes(modelName)) {
      throw new GatewayError(403, "model_not_allowed", "API key cannot access this model");
    }
    const model = snap.models.get(modelName);
    if (!model || !model.enabled || !model.operations.includes(operation)) {
      throw new GatewayError(404, "model_not_found", "Model or operation is unavailable");
    }
    const chars = requestCharacters(operation, parsed) ?? 0;
    const tokens = Math.max(1, Math.ceil(chars / 4));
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

  publicApp.get("/v1/models", async (c) => {
    try {
      const { snap, key, billingAccount } = await authenticatePublicMetadata(c, proxyDeps);
      const data = [];
      for (const model of snap.models.values()) {
        const price = isRoutableModelForKey(snap, proxyDeps, model, key, billingAccount.currency);
        if (!price) continue;
        data.push(buildPublicModelObject(model, price));
      }
      return c.json({ object: "list", data });
    } catch (err) {
      return metadataErrorResponse(c, "chat", err);
    }
  });

  publicApp.get("/v1/models/:model", async (c) => {
    try {
      const { snap, key, billingAccount } = await authenticatePublicMetadata(c, proxyDeps);
      const modelName = decodeURIComponent(c.req.param("model"));
      const model = snap.models.get(modelName);
      if (!model) {
        throw new GatewayError(404, "model_not_found", "Model not found");
      }
      const price = isRoutableModelForKey(snap, proxyDeps, model, key, billingAccount.currency);
      if (!price) {
        throw new GatewayError(404, "model_not_found", "Model not available for this API key");
      }
      return c.json(buildPublicModelObject(model, price));
    } catch (err) {
      return metadataErrorResponse(c, "chat", err);
    }
  });

  publicApp.get("/v1/key", async (c) => {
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
            rpm: billingAccount.rpm,
            tpm: billingAccount.tpm,
            concurrency: billingAccount.concurrency,
          },
        },
      });
    } catch (err) {
      return metadataErrorResponse(c, "chat", err);
    }
  });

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
      const id = rawId?.trim() ?? "";
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        throw new GatewayError(400, "invalid_request", "Generation id must be a valid UUID");
      }
      const details = await queries.getRequestBilling(id);
      const hold = details.hold;
      const charge = details.charge;
      const ownerAccountId = charge?.billingAccountId ?? hold?.billingAccountId;
      if (!ownerAccountId || ownerAccountId !== billingAccount.id) {
        throw new GatewayError(404, "not_found", "Generation not found");
      }
      const ownerMemberId = hold?.enterpriseMemberId ?? null;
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
      const currency = charge?.currency ?? billingAccount.currency;
      const createdAt = charge?.createdAt ?? hold?.createdAt ?? null;
      return c.json({
        data: {
          id,
          model: charge?.model ?? hold?.model ?? null,
          operation: charge?.operation ?? hold?.operation ?? null,
          status: charge?.outcome ?? hold?.state ?? "UNKNOWN",
          tokens_prompt: Number(usage.input_tokens ?? 0),
          tokens_completion: Number(usage.output_tokens ?? 0),
          tokens_cached: Number(usage.cached_input_tokens ?? 0),
          tokens_reasoning: Number(usage.reasoning_tokens ?? 0),
          total_cost_atoms: totalCostAtoms,
          total_cost_decimal: formatAtomsToDecimal(totalCostAtoms),
          currency,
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
