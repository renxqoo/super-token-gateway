import { numberLiteral, parseProviderJson } from "@gateway/ai";
import { isPlainObject, normalizedNumber } from "@gateway/ai/values";
import {
  GatewayError,
  providerBalanceQuerySchema,
  providerBalanceResponseSchema,
  readBounded,
  type ProviderBalanceQuery,
  type ProviderBalanceView,
} from "@gateway/contracts";
import { resolvePinnedProviderPlugin } from "@gateway/plugin-engine";
import { isValidHttpHeaderValue, validateBaseUrl } from "@gateway/runtime";
import type { createSupplierAccountingRepository } from "@gateway/ledger";
import type { InternalApiDeps } from "./internal-route-types.ts";

function balanceDecimal(literal: string): string | undefined {
  const { digits, exponent, negative } = normalizedNumber(literal);
  if (exponent < -18 || digits.length + exponent > 38) return;
  const sign = negative ? "-" : "";
  if (exponent >= 0) return sign + digits + "0".repeat(exponent);
  const padded = digits.padStart(1 - exponent, "0");
  return `${sign}${padded.slice(0, exponent)}.${padded.slice(exponent)}`;
}

function readBalanceField(payload: unknown, path: string) {
  const keys = path.split(".");
  const field = keys.pop()!;
  for (const key of keys) {
    if (!isPlainObject(payload) || !Object.hasOwn(payload, key)) return;
    payload = payload[key];
  }
  if (!isPlainObject(payload) || !Object.hasOwn(payload, field)) return;
  const value = payload[field];
  return { value, exact: typeof value === "number" ? numberLiteral(payload, field) : undefined };
}

function validBalance(payload: unknown, config: ProviderBalanceQuery) {
  if (config.success) {
    const actual = readBalanceField(payload, config.success.path);
    if (!actual || actual.exact !== undefined || actual.value !== config.success.equals) return;
  }
  const amount = readBalanceField(payload, config.amount_path);
  if (!amount || (typeof amount.value !== "string" && typeof amount.value !== "number")) return;
  return balanceDecimal(amount.exact ?? String(amount.value));
}

export async function fetchProviderBalance(
  {
    snapshot,
    transport,
    config: network,
    readBalanceConnection,
  }: {
    snapshot: Pick<
      InternalApiDeps["snapshot"],
      "isLoaded" | "get" | "load" | "decryptChannelSecret"
    >;
    transport?: Pick<NonNullable<InternalApiDeps["transport"]>, "fetch">;
    config?: { privateUpstreamCidrs?: readonly string[] };
    readBalanceConnection: ReturnType<typeof createSupplierAccountingRepository>["balance"];
  },
  accountId: string,
  channelId: string,
  signal: AbortSignal,
  verify = false,
): Promise<ProviderBalanceView & { config_revision: number; connection_revision: number }> {
  const config = snapshot.isLoaded() ? snapshot.get() : await snapshot.load();
  const channel = config.channels.get(channelId.toLowerCase());
  if (!channel || channel.account_id !== accountId.toLowerCase()) {
    throw new GatewayError(404, "not_found", "Channel not found for this upstream account");
  }
  const connection = await readBalanceConnection(accountId, channelId);
  const balanceQuery = providerBalanceQuerySchema.safeParse(connection?.balance);
  if (
    !connection ||
    !balanceQuery.success ||
    (verify && balanceQuery.data.auth.scheme === "none")
  ) {
    throw new GatewayError(422, "balance_query_unconfigured", "Channel has no valid balance query");
  }
  const query = balanceQuery.data;
  let url: URL;
  try {
    const base = validateBaseUrl(channel.base_url, false, network?.privateUpstreamCidrs);
    url = new URL(query.path, base.origin);
  } catch {
    throw new GatewayError(
      422,
      "unsupported_balance_source",
      "Balance query requires HTTPS or an explicitly allowed upstream address",
    );
  }
  const headers = new Headers({ accept: "application/json" });
  if (query.auth.scheme !== "none") {
    const provider = resolvePinnedProviderPlugin(channel.adapter_version_id, config);
    const scheme = provider?.config.auth.scheme;
    if (scheme !== "bearer" && scheme !== "header" && scheme !== "query") {
      throw new GatewayError(
        422,
        "unsupported_balance_credential",
        "Balance query needs a channel with a reusable API token",
      );
    }
    const secret = snapshot.decryptChannelSecret(channel);
    if (!secret || !isValidHttpHeaderValue(secret)) {
      throw new GatewayError(
        422,
        "upstream_credential_missing",
        "Channel has no usable balance query credential",
      );
    }
    if (query.auth.scheme === "bearer") headers.set("authorization", "Bearer " + secret);
    else headers.set(query.auth.header_name, secret);
  }
  if (!transport) {
    throw new GatewayError(503, "upstream_transport_unavailable", "Upstream transport unavailable");
  }

  const timeout = AbortSignal.timeout(5_000);
  const upstreamSignal = AbortSignal.any([signal, timeout]);
  try {
    const response = await transport.fetch(
      url,
      {
        method: "GET",
        headers,
        redirect: "manual",
        signal: upstreamSignal,
      },
      false,
      network?.privateUpstreamCidrs,
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new GatewayError(
        502,
        "upstream_balance_unavailable",
        `Upstream rejected the balance query (HTTP ${response.status})`,
      );
    }
    const bytes = await readBounded(response.body, 16 * 1024, upstreamSignal);
    const result = parseProviderJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const balance = providerBalanceResponseSchema.safeParse({
      channel_id: channel.id,
      amount: validBalance(result, query),
      unit: query.unit,
      observed_at: new Date().toISOString(),
    });
    if (balance.success)
      return {
        ...balance.data,
        config_revision: channel.config_revision,
        connection_revision: channel.connection_revision,
      };
    throw new GatewayError(
      502,
      "invalid_upstream_balance",
      "Upstream did not return a valid balance",
    );
  } catch (error) {
    if (timeout.aborted) {
      throw new GatewayError(504, "upstream_balance_timeout", "Upstream balance query timed out");
    }
    if (error instanceof GatewayError && error.code !== "body_too_large") throw error;
    throw new GatewayError(502, "upstream_balance_unavailable", "Could not read upstream balance");
  }
}

type BalanceObserverDeps = Pick<InternalApiDeps, "snapshot" | "config" | "transport">;

export async function observeProviderBalance(
  deps: BalanceObserverDeps,
  accounting: ReturnType<typeof createSupplierAccountingRepository>,
  accountId: string,
  channelId: string,
  signal: AbortSignal,
  attemptedAt = new Date().toISOString(),
  expected?: { source: string; revision: number },
) {
  const connection = await accounting.balance(accountId, channelId);
  if (expected && (connection?.id !== expected.source || connection.revision !== expected.revision))
    throw new GatewayError(
      409,
      "accounting_revision_changed",
      "Accounting balance configuration changed",
    );
  const channelRevision = deps.snapshot.isLoaded()
    ? deps.snapshot.get().channels.get(channelId.toLowerCase())?.connection_revision
    : undefined;
  try {
    const balance = await fetchProviderBalance(
      {
        snapshot: deps.snapshot,
        config: deps.config,
        ...(deps.transport ? { transport: deps.transport } : {}),
        readBalanceConnection: async () => connection,
      },
      accountId,
      channelId,
      signal,
    );
    if (connection)
      await accounting.recordBalance(
        connection.id,
        connection.revision,
        balance.connection_revision,
        balance,
        attemptedAt,
      );
    return balance;
  } catch (error) {
    if (connection && channelRevision && error instanceof GatewayError && !signal.aborted)
      await accounting.recordBalance(
        connection.id,
        connection.revision,
        channelRevision,
        { error_code: error.code },
        attemptedAt,
      );
    throw error;
  }
}
