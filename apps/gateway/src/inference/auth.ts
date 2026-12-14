import {
  ADMIN_PLAYGROUND_SCOPE,
  GatewayError,
  nativeApiKeyHeaders,
  PLAYGROUND_PROXY_HEADER,
} from "@gateway/contracts";
import type { Operation } from "@gateway/ai/values";
import type { ApiKeyRecord, ConfigSnapshot, BillingAccountRecord } from "@gateway/ledger";
import {
  apiKeyVerifierForLookup,
  clientAddress,
  inCidrs,
  isValidInferenceApiKeyFormat,
} from "@gateway/runtime";
import type { GatewayConfig } from "../config.ts";
import { ProxyRuntimeState } from "../proxy-state.ts";
import type { SnapshotManager } from "../snapshot.ts";
import type { InferenceContext } from "./types.ts";

function extractApiKey(c: InferenceContext, operation?: Operation): string | null {
  const headers = c.req.raw.headers;
  const auth = headers.get("authorization");
  if (auth && (auth.startsWith("Bearer ") || auth.toLowerCase().startsWith("bearer "))) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  if (operation === "messages" || operation === undefined) {
    const xKey = headers.get(nativeApiKeyHeaders.messages)?.trim();
    if (xKey) return xKey;
  }
  if (operation === "gemini" || operation === undefined) {
    const gKey = headers.get(nativeApiKeyHeaders.gemini)?.trim() || c.req.query("key")?.trim();
    if (gKey) return gKey;
  }
  return null;
}

export function billingAccountQuotaScope(id: string): string {
  return `billing-account:${id}`;
}

export function currentSnapshot(snapshot: SnapshotManager): ConfigSnapshot {
  if (snapshot.isDiverged()) {
    throw new GatewayError(
      503,
      "config_diverged",
      "Gateway configuration epoch diverged from database lineage",
    );
  }
  if (!snapshot.isFresh()) {
    throw new GatewayError(503, "config_unavailable", "Gateway configuration is stale");
  }
  return snapshot.get();
}

export function authenticateRequest(
  c: InferenceContext,
  snap: ConfigSnapshot,
  config: GatewayConfig,
  operation?: Operation,
  peerAddress?: string | (() => string | undefined),
  state?: ProxyRuntimeState,
): { key: ApiKeyRecord; billingAccount: BillingAccountRecord } {
  const rawKey = extractApiKey(c, operation);
  if (!rawKey) throw new GatewayError(401, "unauthorized", "Missing API key");
  if (!isValidInferenceApiKeyFormat(rawKey)) {
    throw new GatewayError(401, "unauthorized", "Invalid API key");
  }
  const key = state
    ? state.lookupVerifiedKey(rawKey, snap, config.keyPepper)
    : snap.keysByVerifier.get(apiKeyVerifierForLookup(rawKey, config.keyPepper));
  if (!key || !key.enabled) throw new GatewayError(401, "unauthorized", "Invalid API key");
  if (key.expires_at && Date.parse(key.expires_at) <= Date.now()) {
    throw new GatewayError(401, "key_expired", "API key has expired");
  }
  if (operation !== undefined && key.role === "VIEWER") {
    throw new GatewayError(403, "forbidden", "API key role cannot invoke models");
  }
  assertKeyNetworkAndOperation(c, key, config, operation, peerAddress);
  const billingAccount = snap.billingAccounts.get(key.billing_account_id);
  if (!billingAccount || !billingAccount.enabled) {
    throw new GatewayError(403, "billing_account_disabled", "Billing account is disabled");
  }
  const playgroundScope = c.req.raw.headers.get(PLAYGROUND_PROXY_HEADER);
  if (playgroundScope !== null) {
    if (key.allowed_cidrs.length > 0)
      throw new GatewayError(
        403,
        "ip_not_allowed",
        "Playground cannot verify the client IP for this API key",
      );
    if (playgroundScope !== ADMIN_PLAYGROUND_SCOPE) {
      const [accountId, revision] = playgroundScope.split("/");
      if (accountId !== billingAccount.id)
        throw new GatewayError(
          403,
          "billing_account_not_allowed",
          "API key belongs to another billing account",
        );
      if (
        !revision ||
        !/^\d+$/.test(revision) ||
        Number(revision) > (billingAccount.source_revision ?? 0)
      )
        throw new GatewayError(
          503,
          "config_unavailable",
          "Billing account policy is not synced on this Gateway",
        );
    }
  }
  return { key, billingAccount };
}

export function assertKeyNetworkAndOperation(
  c: InferenceContext,
  key: Pick<ApiKeyRecord, "allowed_cidrs" | "operations">,
  config: GatewayConfig,
  operation?: string,
  peerAddress?: string | (() => string | undefined),
): void {
  if (key.allowed_cidrs.length > 0) {
    const resolvedPeer = typeof peerAddress === "function" ? peerAddress() : peerAddress;
    const addr = clientAddress(
      resolvedPeer,
      c.req.raw.headers.get("x-forwarded-for"),
      config.trustedProxyCidrs,
    );
    if (!addr || !inCidrs(addr, key.allowed_cidrs)) {
      throw new GatewayError(403, "ip_not_allowed", "Client IP address is not permitted");
    }
  }
  if (operation !== undefined && key.operations.length > 0 && !key.operations.includes(operation)) {
    throw new GatewayError(403, "operation_not_allowed", "API key cannot invoke this operation");
  }
}

export const peerOf = (c: { env?: unknown }): string | (() => string | undefined) | undefined => {
  const env = c.env as
    { peerAddress?: string; getPeerAddress?: () => string | undefined } | undefined;
  return env?.peerAddress ?? env?.getPeerAddress;
};
