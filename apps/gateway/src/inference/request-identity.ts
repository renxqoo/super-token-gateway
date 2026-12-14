import { GatewayError } from "@gateway/contracts";
import { responseHeaders } from "./attempt/response/http.ts";
import { canonical } from "@gateway/kernel";
import { normalizedNumber } from "@gateway/ai/values";
import { formatProtocolError, numberLiteral } from "@gateway/ai";
import { sha256 } from "@gateway/runtime";
import type { InferenceRequest } from "./types.ts";
import type { InferenceTelemetry } from "./telemetry.ts";

export type RequestIdentity = {
  key: string;
  fingerprint: string;
  matchesLegacyFingerprint?: (fingerprint: string) => Promise<boolean>;
};

export async function identifyRequest(
  request: InferenceRequest,
  key: string,
): Promise<RequestIdentity> {
  const memberId = request.key.enterprise_member_id;
  const scoped = memberId ? `\u001fenterprise:${memberId}:${await sha256(key)}` : key;
  const rawBody = request.identityBody;
  if (!rawBody) return { key: scoped, fingerprint: `v1:${await fingerprintInference(request)}` };
  const rawModel = request.identityModel ?? null;
  return {
    key: scoped,
    fingerprint: `v2:${await fingerprintInference(request, rawBody, rawModel)}`,
    async matchesLegacyFingerprint(fingerprint) {
      if (fingerprint.startsWith("v1:")) {
        return fingerprint === `v1:${await fingerprintInference(request)}`;
      }
      const oldModel = typeof rawBody.model === "string" ? rawBody.model.trim() : "";
      return (
        oldModel !== rawModel &&
        fingerprint === `v2:${await fingerprintInference(request, rawBody, oldModel)}`
      );
    },
  };
}

export async function findReplayResponse(
  request: InferenceRequest,
  telemetry: InferenceTelemetry,
  identity: RequestIdentity,
): Promise<Response | null> {
  const { deps, billingAccount, operation } = request;
  const prior = await deps.ledger.findIdempotentHold(
    billingAccount.id,
    operation,
    identity.key,
    identity.fingerprint,
  );
  if (!prior) return null;
  if (
    !prior.matches &&
    !(
      prior.fingerprint &&
      identity.matchesLegacyFingerprint &&
      (await identity.matchesLegacyFingerprint(prior.fingerprint))
    )
  ) {
    throw new GatewayError(
      409,
      "idempotency_conflict",
      "Idempotency key reused with different request fingerprint",
    );
  }
  return replayResponse(request, telemetry, prior.requestId, prior.state);
}

export function replayResponse(
  { c, operation, trace }: InferenceRequest,
  telemetry: InferenceTelemetry,
  priorId: string,
  priorState: string | undefined,
): Response {
  const inProgress = priorState === "HELD";
  const code = inProgress ? "idempotency_in_progress" : "idempotency_replayed";
  const message = inProgress
    ? "Request with this Idempotency-Key is already in progress"
    : `Request already finalized with state ${priorState ?? "UNKNOWN"}`;
  telemetry.setBillingRequestId(priorId);
  telemetry.emitAccessLog(409, code);
  return c.json(
    formatProtocolError(operation, 409, code, message, priorId),
    409,
    responseHeaders(priorId, trace, { "x-should-retry": "false" }),
  );
}

async function fingerprintInference(
  request: InferenceRequest,
  clientBody = request.clientBody,
  modelName: string | null = request.model.name,
): Promise<string> {
  const { multipartEntries, operation, billingAccount } = request;
  const body = multipartEntries
    ? await Promise.all(
        multipartEntries.map(async ([field, value]) => [
          field,
          typeof value === "string"
            ? value
            : {
                filename: value.name,
                type: value.type,
                sha256: new Bun.CryptoHasher("sha256")
                  .update(await value.arrayBuffer())
                  .digest("hex"),
              },
        ]),
      )
    : clientBody;
  return sha256(
    canonical(
      { billing_account_id: billingAccount.id, operation, model: modelName, body },
      (parent, key) => {
        const literal = numberLiteral(parent, key);
        if (!literal) return undefined;
        const rounded = String(Number(literal));
        if (literal === rounded) return undefined;
        if (!Number.isFinite(Number(literal))) return literal;
        const exact = normalizedNumber(literal);
        const value = normalizedNumber(rounded);
        return exact.digits === value.digits &&
          exact.exponent === value.exponent &&
          exact.negative === value.negative
          ? undefined
          : literal;
      },
    ),
  );
}
