import {
  encodeTokenCount,
  formatProtocolError,
  parseProviderJson,
  prepareUpstreamRequest,
  readProviderTokenCount,
} from "@gateway/ai";
import { readBounded, type FastUpstreamResult } from "@gateway/contracts";
import { stripRoutingExtensions, type DispatchCandidate } from "../routing.ts";
import { createKeySigner } from "./ai.ts";
import { sanitizeUpstreamContentType, type GatewayDeps } from "./types.ts";

const utf8Decoder = new TextDecoder("utf-8");

async function readUpstreamBytes(
  result: FastUpstreamResult,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (result.fast) {
    return result.body.byteLength > maxBytes ? result.body.subarray(0, maxBytes) : result.body;
  }
  try {
    return await readBounded(result.response.body, maxBytes, signal);
  } catch {
    void result.response.body?.cancel().catch(() => undefined);
    return new Uint8Array(0);
  }
}

export async function dispatchCountTokens(input: {
  deps: GatewayDeps;
  protocol: "messages" | "responses" | "gemini";
  requestId: string;
  clientBody: Record<string, unknown>;
  clientHeaders: Headers;
  estimatedTokens: number;
  candidates: readonly DispatchCandidate[];
  signal: AbortSignal;
}): Promise<Response> {
  const { deps, protocol, requestId, clientBody, clientHeaders, estimatedTokens, candidates } =
    input;
  const maxErrBytes = Math.min(deps.config.maxBodyBytes, 65_536);

  for (const candidate of candidates) {
    if (input.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    const attemptController = new AbortController();
    const timeoutMs = Math.max(deps.config.connectTimeoutMs, 5_000);
    const timer = setTimeout(() => attemptController.abort(new Error("count_timeout")), timeoutMs);
    timer.unref();
    const onAbort = () => attemptController.abort(input.signal.reason);
    input.signal.addEventListener("abort", onAbort, { once: true });

    try {
      const outboundBody = stripRoutingExtensions(
        clientBody,
        protocol,
        candidate.model.publicId,
        false,
      );
      const signer = createKeySigner(candidate.channelKey.secret, deps.vertexTokens);
      const prepared = await prepareUpstreamRequest({
        binding: candidate.route.binding,
        signer,
        operation: protocol,
        clientBody: outboundBody,
        clientHeaders,
        isStream: false,
        estimateInputTokens: false,
        signal: attemptController.signal,
      });
      if (!prepared.tokenCount) continue;

      const fastResult = await deps.transport.fetchFast(
        prepared.tokenCount.url,
        {
          method: "POST",
          headers: prepared.tokenCount.headers,
          body: prepared.tokenCount.body,
          signal: attemptController.signal,
          dispatchDeadline: performance.now() + timeoutMs,
        },
        deps.config.allowPrivateUpstream,
        deps.config.privateUpstreamCidrs,
      );

      const status = fastResult.fast ? fastResult.status : fastResult.response.status;
      const contentType = fastResult.fast
        ? fastResult.contentType
        : (fastResult.response.headers.get("content-type") ?? "application/json");
      const bytes = await readUpstreamBytes(
        fastResult,
        status >= 400 ? maxErrBytes : deps.config.maxBodyBytes,
        attemptController.signal,
      );

      if (status >= 200 && status < 300) {
        try {
          const parsed = parseProviderJson(utf8Decoder.decode(bytes));
          const counted = readProviderTokenCount(parsed, prepared.tokenCount.inputTokensPath);
          if (counted !== undefined) {
            return new Response(JSON.stringify(encodeTokenCount(protocol, counted)), {
              status: 200,
              headers: {
                "content-type": "application/json",
                "x-request-id": requestId,
                "x-gateway-channel": candidate.route.channel.name,
              },
            });
          }
        } catch {}
        continue;
      }

      if (
        status >= 400 &&
        status < 500 &&
        status !== 401 &&
        status !== 402 &&
        status !== 403 &&
        status !== 429
      ) {
        return new Response(
          bytes.byteLength > 0
            ? (bytes as BodyInit)
            : JSON.stringify(
                formatProtocolError(
                  protocol,
                  status,
                  "upstream_client_error",
                  `Upstream returned HTTP ${status}`,
                  requestId,
                ),
              ),
          {
            status,
            headers: {
              "content-type":
                bytes.byteLength > 0
                  ? sanitizeUpstreamContentType(
                      contentType,
                      "application/json",
                      "application/octet-stream",
                    )
                  : "application/json",
              "x-request-id": requestId,
              "x-gateway-channel": candidate.route.channel.name,
            },
          },
        );
      }
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", onAbort);
    }
  }

  return new Response(JSON.stringify(encodeTokenCount(protocol, estimatedTokens)), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "x-request-id": requestId,
    },
  });
}
