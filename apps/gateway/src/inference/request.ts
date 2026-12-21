import {
  estimateRequestTokens,
  explicitThinkingMinOutputTokens,
  isMultipartOperation,
  parseClientJson,
  resolveOutputReservationBounds,
  transformRequestTexts,
} from "@gateway/ai";
import { isConversationalOperation, object, type Operation } from "@gateway/ai/values";
import { GatewayError, readBounded } from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import type { AuthenticatedApiKey } from "../auth.ts";
import { parseRoutingExtensions } from "../routing.ts";
import type { GatewaySnapshot } from "../snapshot.ts";
import type { DecodedInferenceRequest, GatewayDeps } from "./types.ts";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export type DecodeRequestInput = {
  readonly deps: GatewayDeps;
  readonly request: Request;
  readonly operation: Operation;
  readonly apiKey: AuthenticatedApiKey;
  readonly snapshot: GatewaySnapshot;
  readonly modelFromPath?: string | undefined;
  readonly streamFromPath?: boolean | undefined;
};

async function parseRequestPayload(
  request: Request,
  operation: Operation,
  maxBodyBytes: number,
): Promise<{
  clientBody: Record<string, unknown>;
  multipartEntries?: [string, string | File][];
}> {
  const contentType = request.headers.get("content-type") ?? "";
  if (
    isMultipartOperation(operation) &&
    contentType.toLowerCase().includes("multipart/form-data")
  ) {
    const bytes = await readBounded(request.body, maxBodyBytes, request.signal);
    if (bytes.byteLength === 0) {
      throw new GatewayError(400, "invalid_request", "Request body must not be empty");
    }
    let form: FormData;
    try {
      form = await new Request(request.url, {
        method: "POST",
        headers: { "content-type": contentType },
        body: bytes as BodyInit,
      }).formData();
    } catch {
      throw new GatewayError(400, "invalid_request", "Invalid multipart form-data body");
    }
    const entries: [string, string | File][] = [];
    const clientBody: Record<string, unknown> = {};
    for (const [key, value] of form.entries()) {
      entries.push([key, value]);
      if (typeof value === "string") {
        const existing = clientBody[key];
        if (existing === undefined) {
          clientBody[key] = value;
        } else if (key !== "model") {
          clientBody[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
        }
      }
    }
    return { clientBody, multipartEntries: entries };
  }
  const bytes = await readBounded(request.body, maxBodyBytes, request.signal);
  if (bytes.byteLength === 0) {
    throw new GatewayError(400, "invalid_request", "Request body must not be empty");
  }
  let text: string;
  try {
    text = utf8Decoder.decode(bytes);
  } catch {
    throw new GatewayError(400, "invalid_request", "Request body must be valid UTF-8");
  }
  let parsed: unknown;
  try {
    parsed = parseClientJson(text);
  } catch {
    throw new GatewayError(400, "invalid_json", "Request body must be valid JSON");
  }
  try {
    return { clientBody: object(parsed) };
  } catch {
    throw new GatewayError(400, "invalid_request", "Request body must be a JSON object");
  }
}

async function applyRequestContentPolicies(input: {
  deps: GatewayDeps;
  requestId: string;
  apiKey: AuthenticatedApiKey;
  operation: Operation;
  modelName: string;
  body: Record<string, unknown>;
  signal: AbortSignal;
}): Promise<Record<string, unknown>> {
  const { deps, requestId, apiKey, operation, modelName, signal } = input;
  let body = input.body;

  if (deps.config.piiGuardMode !== "off") {
    let blockedRule: string | undefined;
    const piiResult = await transformRequestTexts(body, operation, async (text) => {
      const inspected = deps.piiGuard.inspect(text);
      if (inspected.action === "blocked") {
        blockedRule = inspected.findings[0]?.rule ?? "pii_detected";
        return { blocked: true, text };
      }
      return { blocked: false, text: inspected.text };
    });
    if (piiResult.blocked) {
      throw new GatewayError(
        400,
        "content_blocked",
        `Request blocked by PII guard policy (${blockedRule ?? "pii_detected"})`,
      );
    }
    body = piiResult.body;
  }

  if (deps.moderationWebhook) {
    let blockStatus = 400;
    let blockCode = "content_blocked";
    let blockMessage = "Request blocked by moderation policy";
    const webhook = deps.moderationWebhook;
    const modResult = await transformRequestTexts(body, operation, async (text) => {
      const decision = await webhook.check(
        {
          request_id: requestId,
          stage: "request",
          model: modelName,
          operation,
          organization_id: apiKey.organizationId,
          text,
        },
        signal,
      );
      if (decision.action === "block") {
        blockStatus = decision.http_status;
        blockCode = decision.rule_code;
        blockMessage = decision.message;
        return { blocked: true, text };
      }
      if (decision.action === "redact") {
        return { blocked: false, text: decision.text };
      }
      return { blocked: false, text };
    });
    if (modResult.blocked) {
      throw new GatewayError(blockStatus, blockCode, blockMessage);
    }
    body = modResult.body;
  }

  return body;
}

export async function decodeInferenceRequest(
  input: DecodeRequestInput,
): Promise<DecodedInferenceRequest> {
  const startedAtMs = performance.now();
  const requestId = fastUuidV7();
  const { deps, request, operation, apiKey, snapshot, modelFromPath, streamFromPath } = input;
  const { clientBody: rawBody, multipartEntries } = await parseRequestPayload(
    request,
    operation,
    deps.config.maxBodyBytes,
  );
  const rawModel =
    modelFromPath ??
    (typeof rawBody.model === "string" && rawBody.model.trim().length > 0
      ? rawBody.model.trim()
      : "");
  if (!rawModel) {
    throw new GatewayError(400, "invalid_request", "Missing required model field");
  }

  const routing = parseRoutingExtensions(
    rawModel,
    rawBody,
    snapshot.modelsByPublicId,
    deps.config.defaultRoutingStrategy,
  );
  const model = snapshot.modelsByPublicId.get(routing.primaryModel);
  if (!model) {
    throw new GatewayError(404, "model_not_found", `Unknown or disabled model: ${rawModel}`);
  }

  const clientBody = await applyRequestContentPolicies({
    deps,
    requestId,
    apiKey,
    operation,
    modelName: model.publicId,
    body: rawBody,
    signal: request.signal,
  });

  let syncedMultipartEntries: [string, string | File][] | undefined;
  if (multipartEntries) {
    const arrayCursors = new Map<string, number>();
    syncedMultipartEntries = multipartEntries.map(([key, value]): [string, string | File] => {
      if (typeof value !== "string") return [key, value];
      const updated = clientBody[key];
      if (typeof updated === "string") return [key, updated];
      if (Array.isArray(updated)) {
        const idx = arrayCursors.get(key) ?? 0;
        arrayCursors.set(key, idx + 1);
        const item = updated[idx];
        return [key, typeof item === "string" ? item : value];
      }
      return [key, value];
    });
  }

  const isStream =
    streamFromPath === true ||
    clientBody.stream === true ||
    clientBody.stream === "true" ||
    (operation === "speech" && clientBody.stream_format === "sse");

  const estimatedInputTokens = estimateRequestTokens(operation, clientBody);
  const { outputBound: requestedOutputBound } =
    isConversationalOperation(operation) || operation === "completions"
      ? resolveOutputReservationBounds(clientBody, operation, model.maxOutputTokens)
      : { outputBound: 0 };
  const requiredOutputTokens = explicitThinkingMinOutputTokens(operation, clientBody);

  return {
    requestId,
    operation,
    isStream,
    clientBody,
    clientHeaders: request.headers,
    ...(syncedMultipartEntries ? { multipartEntries: syncedMultipartEntries } : {}),
    rawModel,
    routing,
    estimatedInputTokens,
    requestedOutputBound,
    requiredOutputTokens,
    startedAtMs,
  };
}

export async function decodeCountTokensRequest(input: {
  request: Request;
  operation: "messages" | "responses" | "gemini";
  maxBodyBytes: number;
  modelFromPath?: string | undefined;
}): Promise<{ model: string; clientBody: Record<string, unknown>; estimatedTokens: number }> {
  const { clientBody } = await parseRequestPayload(
    input.request,
    input.operation,
    input.maxBodyBytes,
  );
  const model =
    input.modelFromPath ??
    (typeof clientBody.model === "string" && clientBody.model.trim().length > 0
      ? clientBody.model.trim()
      : "");
  if (!model) {
    throw new GatewayError(400, "invalid_request", "Missing required model field");
  }
  return {
    model,
    clientBody,
    estimatedTokens: estimateRequestTokens(input.operation, clientBody),
  };
}
