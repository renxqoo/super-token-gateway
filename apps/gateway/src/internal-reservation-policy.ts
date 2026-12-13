import { GatewayError, requestReservationPolicyInputSchema } from "@gateway/contracts";
import {
  DEFAULT_REQUEST_RESERVATION_POLICY,
  matchesReservationFilter,
  type PublishedRequestReservationPolicy,
  type RequestReservationPolicy,
} from "@gateway/kernel";
import type { ConfigSnapshot } from "@gateway/ledger";
import { DEFAULT_MIN_CLAMPED_OUTPUT_TOKENS } from "./config.ts";
import type { InternalApiDeps, InternalJsonRoute, InternalRoute } from "./internal-route-types.ts";

const path = "/internal/v1/request-reservation-policy";

function currentPolicy(snapshot: ConfigSnapshot): PublishedRequestReservationPolicy {
  return (
    snapshot.requestReservationPolicy ?? { revision: 0, ...DEFAULT_REQUEST_RESERVATION_POLICY }
  );
}

function previewScopes(snapshot: ConfigSnapshot, rules: RequestReservationPolicy["rules"]) {
  const candidates = [...snapshot.routesByModel.values()].flat();
  return rules.map(({ id, name, scope }) => {
    if (scope.billing_account_id && !snapshot.billingAccounts.has(scope.billing_account_id))
      throw new GatewayError(
        400,
        "validation_error",
        `Rule ${name}: billing account does not exist`,
      );
    if (scope.model && !snapshot.models.has(scope.model))
      throw new GatewayError(400, "validation_error", `Rule ${name}: model does not exist`);
    if (scope.upstream_account_id && !snapshot.accounts.has(scope.upstream_account_id))
      throw new GatewayError(
        400,
        "validation_error",
        `Rule ${name}: upstream account does not exist`,
      );
    const channelIds =
      typeof scope.channel_id === "string" ? [scope.channel_id] : (scope.channel_id ?? []);
    for (const channelId of channelIds) {
      const channel = snapshot.channels.get(channelId);
      if (
        !channel ||
        (scope.upstream_account_id && channel.account_id !== scope.upstream_account_id)
      )
        throw new GatewayError(
          400,
          "validation_error",
          `Rule ${name}: channel does not match its upstream account`,
        );
    }
    const routes = candidates.filter(
      (route) =>
        (!scope.model || route.model_name === scope.model) &&
        (scope.operation === undefined ||
          route.operations.some((operation) =>
            matchesReservationFilter(scope.operation, operation),
          )) &&
        matchesReservationFilter(scope.channel_id, route.channel_id) &&
        (!scope.upstream_account_id ||
          snapshot.channels.get(route.channel_id)?.account_id === scope.upstream_account_id),
    );
    return {
      id,
      billing_account_count: scope.billing_account_id ? 1 : snapshot.billingAccounts.size,
      route_count: routes.length,
      channel_count: new Set(routes.map((route) => route.channel_id)).size,
    };
  });
}

export function registerInternalReservationPolicy(
  deps: InternalApiDeps,
  route: InternalRoute,
  jsonRoute: InternalJsonRoute,
  onConfigUpdated: (epoch: number) => Promise<void>,
) {
  route("GET", path, "finance", async (c) => {
    return c.json(currentPolicy(await deps.catalog.loadSnapshot()));
  });
  jsonRoute("PUT", path, "finance", requestReservationPolicyInputSchema, async (c, body) => {
    const snapshot = await deps.catalog.loadSnapshot();
    const current = currentPolicy(snapshot);
    if (current.revision !== body.expected_revision)
      throw new GatewayError(
        409,
        "request_reservation_policy_conflict",
        "Request reservation policy has changed",
      );
    const min = deps.config.minClampedOutputTokens ?? DEFAULT_MIN_CLAMPED_OUTPUT_TOKENS;
    for (const policy of [body.default_policy, ...body.rules.map((rule) => rule.policy)]) {
      if (
        policy.mode === "REGULAR" &&
        policy.max_clamped_output_tokens !== undefined &&
        policy.max_clamped_output_tokens < min
      )
        throw new GatewayError(400, "validation_error", `降额后输出上限至少为 ${min} Token`);
    }
    const scopes = previewScopes(snapshot, body.rules);
    const next = {
      revision: current.revision + 1,
      default_policy: body.default_policy,
      rules: body.rules,
    };
    if (body.dry_run)
      return c.json({ policy: next, scopes, billing_account_count: snapshot.billingAccounts.size });
    const [updated] = await deps.db<{ epoch: number }[]>`
      UPDATE public.config_epoch
      SET request_reservation_policy = ${JSON.stringify(next)}::text::jsonb, version = version + 1, updated_at = now()
      WHERE id = 1 AND version = ${snapshot.epoch} RETURNING version AS epoch
    `;
    if (!updated)
      throw new GatewayError(
        409,
        "request_reservation_policy_conflict",
        "Configuration has changed",
      );
    await onConfigUpdated(Number(updated.epoch));
    return c.json({ policy: next, scopes, billing_account_count: snapshot.billingAccounts.size });
  });
}
