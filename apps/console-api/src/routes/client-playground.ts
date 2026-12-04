import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { GatewayError, optionalObject } from "@gateway/contracts";
import { requireBillingAccountAccess } from "../auth.ts";
import { billingAccountPreferences } from "../db/schema.ts";
import {
  forwardPlaygroundRequest,
  playgroundInputSchema,
  playgroundKeySchema,
} from "../playground-proxy.ts";
import { clientApiKeyCreatorRoles, issuePlaygroundKey } from "./api-keys.ts";
import {
  parseJsonBody,
  parseUuid,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const clientPlaygroundSchema = playgroundInputSchema.extend({
  api_key: playgroundKeySchema.optional(),
});

function providerTokens(value: unknown) {
  return Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
        .map((item) => item.trim().toLowerCase())
    : [];
}

function applyAccountRoutingPreferences(
  body: Record<string, unknown>,
  preferences: typeof billingAccountPreferences.$inferSelect | undefined,
) {
  if (!preferences) return body;
  const provider = { ...optionalObject(body.provider) };
  const only = providerTokens(provider.only);
  const allowed = providerTokens(preferences.allowedProviders);
  if (allowed.length > 0) {
    provider.only = only.length > 0 ? only.filter((token) => allowed.includes(token)) : allowed;
    if ((provider.only as string[]).length === 0) {
      throw new GatewayError(
        403,
        "forbidden",
        "Requested providers cannot satisfy account routing preferences",
      );
    }
  }
  if (preferences.ignoredProviders.length > 0) {
    provider.ignore = [
      ...new Set([
        ...providerTokens(provider.ignore),
        ...providerTokens(preferences.ignoredProviders),
      ]),
    ];
  }
  if (preferences.defaultProviderSort !== "default") {
    provider.default_sort = preferences.defaultProviderSort;
  }
  if (preferences.zdrOnly) provider.zdr = true;
  return {
    ...body,
    ...(Object.keys(provider).length > 0 ? { provider } : {}),
    ...(providerTokens(body.models).length === 0 && preferences.fallbackModels.length > 0
      ? { models: preferences.fallbackModels }
      : {}),
  };
}

export function createClientPlaygroundRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  app.post(
    "/billing-accounts/:billingAccountId/playground/invoke",
    requireClientAuth(deps),
    async (c) => {
      const user = c.get("user");
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      await requireBillingAccountAccess(
        deps.orm,
        user.id,
        billingAccountId,
        clientApiKeyCreatorRoles,
      );
      const input = await parseJsonBody(c, clientPlaygroundSchema);
      const [preferences] = await deps.orm
        .select()
        .from(billingAccountPreferences)
        .where(eq(billingAccountPreferences.billingAccountId, billingAccountId))
        .limit(1);
      const payloadBody = applyAccountRoutingPreferences(input.body, preferences);
      const apiKey = input.api_key ?? (await issuePlaygroundKey(deps, user, billingAccountId));
      return forwardPlaygroundRequest({
        gatewayPublicUrl: deps.config.gatewayPublicUrl,
        protocol: input.protocol,
        model: input.model,
        apiKey,
        body: payloadBody,
        stream: input.stream,
        signal: c.req.raw.signal,
      });
    },
  );
  return app;
}
