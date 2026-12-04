import { Hono } from "hono";
import { GatewayError } from "@gateway/contracts";
import { requireBillingAccountAccess } from "../auth.ts";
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

export function createClientPlaygroundRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  app.post(
    "/billing-accounts/:billingAccountId/playground/invoke",
    requireClientAuth(deps),
    async (c) => {
      const user = c.get("user");
      const billingAccountId = parseUuid(c.req.param("billingAccountId"), "billingAccountId");
      const access = await requireBillingAccountAccess(
        deps.orm,
        user.id,
        billingAccountId,
        clientApiKeyCreatorRoles,
      );
      const input = await parseJsonBody(c, clientPlaygroundSchema);
      const account = access.billingAccount;
      const synced =
        account.gatewaySynced && account.syncStatus === "SYNCED"
          ? account
          : await deps.sync.admission.ensureBillingAccountSynced(billingAccountId);
      if (!synced.gatewaySynced || synced.syncStatus !== "SYNCED")
        throw new GatewayError(503, "config_unavailable", "Billing account policy is not synced");
      const apiKey = input.api_key ?? (await issuePlaygroundKey(deps, user, billingAccountId));
      return forwardPlaygroundRequest({
        gatewayPublicUrl: deps.config.gatewayPublicUrl,
        protocol: input.protocol,
        model: input.model,
        apiKey,
        billingAccount: { id: synced.gatewayBillingAccountId, revision: synced.desiredRevision },
        body: input.body,
        stream: input.stream,
        signal: c.req.raw.signal,
      });
    },
  );
  return app;
}
