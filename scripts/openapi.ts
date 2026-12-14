import { z } from "zod";
import {
  ENTERPRISE_MEMBER_QUOTA_QUERY_PATH,
  SUPPLIER_BALANCE_QUERY_PATH,
  enterpriseMemberQuotaResponseSchema,
  providerBalanceResponseSchema,
  supplierBalanceAccountIdsSchema,
  supplierBalanceQueryResponseSchema,
} from "@gateway/contracts";
import { SCHEMA_VERSION } from "@gateway/ledger";
import { fileURLToPath } from "node:url";
import { createGatewayRuntime } from "../apps/gateway/src/app.ts";
import { loadConfigFromEnv } from "../apps/gateway/src/config.ts";

const { publicApp, internalApp, internalRequestBodies, internalRouteRoles, close } =
  createGatewayRuntime({
    config: loadConfigFromEnv(
      {
        GATEWAY_MODE: "gateway",
        DATABASE_URL: "postgres://openapi@127.0.0.1:1/openapi",
        KEY_PEPPER: "openapi-generation-only",
        INTERNAL_AUTH_FILE: fileURLToPath(
          new URL("../tests/fixtures/internal-auth.json", import.meta.url),
        ),
        ENCRYPTION_KEY: "0".repeat(64),
      },
      [],
    ),
    wasmExecutor: null,
  });

const bearerAuth = { type: "http", scheme: "bearer" };
const jsonObject = { type: "object", additionalProperties: true };
const errorSchema = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: { code: { type: "string" }, message: { type: "string" } },
    },
  },
};
const jsonError = {
  description: "Gateway error",
  content: { "application/json": { schema: errorSchema } },
};
const multipartPaths = new Set([
  "/v1/images/edits",
  "/v1/audio/transcriptions",
  "/v1/audio/translations",
  "/v1/files",
]);
const queryParameters: Record<string, string[]> = {
  "/internal/v1/upstream-accounts/:accountId/provider-balance": ["channel_id"],
  "/internal/v1/catalog/inventory": ["known_stamp", "stamp_only"],
  "/v1/generation": ["id"],
  "/v1/videos": ["status", "limit", "offset"],
  "/internal/v1/request-logs": [
    "limit",
    "request_id",
    "billing_account_id",
    "enterprise_member_id",
    "model",
    "channel",
    "channel_id",
    "failure_kind",
    "failed_channel_id",
    "outcome",
    "before_started_at",
    "before_request_id",
  ],
  "/internal/v1/health/channels": ["include_all"],
  "/internal/v1/health/channels/summary": ["window", "channel_id", "model", "node_id"],
  "/internal/v1/health/channels/timeseries": [
    "from",
    "to",
    "window",
    "granularity",
    "channel_id",
    "model",
    "node_id",
  ],
  "/internal/v1/health/channels/events": [
    "channel_id",
    "event_type",
    "severity",
    "limit",
    "before_occurred_at",
    "before_id",
  ],
  "/internal/v1/plugins": ["capability"],
  "/internal/v1/plugins/builtins": ["capability"],
  "/internal/v1/releases": ["kind", "model_name", "limit", "offset"],
  "/internal/v1/pricing-overrides": ["billing_account_id"],
  "/internal/v1/wallet-transfers": ["reference", "limit", "offset"],
  "/internal/v1/wallets/:billingAccountId/transfer-balance": ["currency"],
  "/internal/v1/wallets/:billingAccountId": ["currency"],
  "/internal/v1/upstream-accounts/:accountId/balance": ["currency"],
  "/internal/v1/charges": [
    "billing_account_id",
    "api_key_id",
    "request_id",
    "member_id",
    "outcome",
    "from",
    "to",
    "limit",
    "offset",
    "pagination",
    "before_created_at",
    "before_id",
    "include_settlement_basis",
  ],
  "/internal/v1/async-tasks": [
    "billing_account_id",
    "status",
    "refund_eligibility",
    "limit",
    "offset",
  ],
  "/internal/v1/reconciliation/cases": [
    "limit",
    "offset",
    "min_age_days",
    "filter",
    "billing_account_id",
    "account_id",
    "channel_id",
    "request_id",
  ],
  "/internal/v1/ledger-entries": [
    "side",
    "entity_id",
    "journal_id",
    "request_id",
    "kind",
    "from",
    "to",
    "limit",
    "offset",
    "pagination",
    "before_created_at",
    "before_journal_id",
    "before_ordinal",
  ],
  "/internal/v1/holds": ["state", "billing_account_id", "limit", "offset"],
  "/internal/v1/funding-operations": [
    "side",
    "entity_id",
    "billing_account_id",
    "account_id",
    "kind",
    "currency",
    "from",
    "to",
    "limit",
    "offset",
    "pagination",
    "before_created_at",
    "before_id",
  ],
  "/internal/v1/finance/summary": ["billing_account_id", "currency", "from", "to"],
  "/internal/v1/finance/statements/suppliers": ["account_id", "currency", "from", "to"],
  "/internal/v1/finance/statements/customers": [
    "billing_account_id",
    "currency",
    "from",
    "to",
    "limit",
    "offset",
    "order",
  ],
  "/internal/v1/console/billing-accounts/:billingAccountId/enterprise/balance": [
    "member_id",
    "self_member_id",
  ],
  "/internal/v1/console/billing-accounts/:billingAccountId/enterprise/allocations/operations/:operationId":
    ["member_id"],
  "/internal/v1/console/enterprise-overruns": [
    "billing_account_id",
    "from",
    "to",
    "limit",
    "offset",
  ],
};

const paths: Record<string, Record<string, unknown>> = {};
try {
  for (const [listener, routes] of [
    ["public", publicApp.routes],
    ["internal", internalApp.routes],
  ] as const) {
    for (const { method, path } of routes) {
      if (method === "ALL" || path.endsWith("*")) continue;
      const internal = listener === "internal";
      const taskStatusPath = path.startsWith("/v1/videos/:taskId");
      const videoPoll = taskStatusPath && method === "GET";
      const videoCancel = taskStatusPath && method === "POST";
      const inference =
        !internal &&
        method === "POST" &&
        !taskStatusPath &&
        path !== "/v1/messages/count_tokens" &&
        path !== "/v1/responses/input_tokens";
      const publicMetadataPaths = new Set([
        "/v1/models",
        "/v1/models/:model",
        "/v1/key",
        "/v1/credits",
        "/v1/generation",
        "/v1/generations/:id",
        "/v1/messages/count_tokens",
        "/v1/responses/input_tokens",
      ]);
      const apiKeyRequired =
        inference ||
        publicMetadataPaths.has(path) ||
        taskStatusPath ||
        (path === "/v1/videos" && method === "GET");
      const security: Record<string, string[]>[] = [];
      if (internal) security.push({ internalBearer: [] });
      if (apiKeyRequired) security.push({ billingAccountBearer: [] });
      if (
        path === "/v1/messages" ||
        path === "/v1/messages/count_tokens" ||
        path === "/v1/models" ||
        path === "/v1/models/:model"
      )
        security.push({ anthropicKey: [] });
      if (
        path === "/v1beta/models/:action" ||
        path === "/v1/models" ||
        path === "/v1/models/:model"
      ) {
        security.push({ geminiHeaderKey: [] }, { geminiQueryKey: [] });
      }
      const parameters: Record<string, unknown>[] = [...path.matchAll(/:([\w]+)/g)].map(
        ([, name]) => ({
          name,
          in: "path",
          required: true,
          schema:
            name?.endsWith("Id") && name !== "taskId"
              ? { type: "string", format: "uuid" }
              : { type: "string" },
          ...(name === "action"
            ? {
                description:
                  "MODEL:generateContent, MODEL:streamGenerateContent, or MODEL:countTokens",
              }
            : {}),
        }),
      );
      if (inference) {
        parameters.push({
          name: "Idempotency-Key",
          in: "header",
          required: false,
          schema: { type: "string" },
        });
      }
      if (method === "GET") {
        for (const name of queryParameters[path] ?? []) {
          parameters.push({
            name,
            in: "query",
            required:
              path === "/internal/v1/upstream-accounts/:accountId/provider-balance" ||
              (path === "/internal/v1/wallets/:billingAccountId/transfer-balance" &&
                name === "currency"),
            schema: name.endsWith("_id") ? { type: "string", format: "uuid" } : { type: "string" },
          });
        }
      }
      if (path === SUPPLIER_BALANCE_QUERY_PATH && method === "GET") {
        const { $schema: _schema, ...schema } = z.toJSONSchema(supplierBalanceAccountIdsSchema);
        parameters.push({
          name: "account_ids",
          in: "query",
          required: true,
          style: "form",
          explode: false,
          schema,
        });
      }
      const jsonBody = internalRequestBodies.get(`${method} ${path}`);
      const role = internalRouteRoles.get(`${method} ${path}`);
      if (internal && !role) throw new Error(`Missing authorization role for ${method} ${path}`);
      if (internal && method !== "GET" && !jsonBody) {
        throw new Error(`Missing request schema for ${method} ${path}`);
      }
      const requestContent: Record<string, unknown> = {};
      if (jsonBody) {
        const schema = z.toJSONSchema(jsonBody.schema, { io: "input" });
        delete schema.$schema;
        requestContent["application/json"] = { schema };
      }
      if (inference) {
        requestContent["application/json"] = {
          schema: {
            ...jsonObject,
            ...(path !== "/v1beta/models/:action"
              ? { required: ["model"], properties: { model: { type: "string" } } }
              : {}),
          },
        };
      }
      if (multipartPaths.has(path)) {
        requestContent["multipart/form-data"] = { schema: jsonObject };
      }
      let responseSchema = {};
      if (path === SUPPLIER_BALANCE_QUERY_PATH && method === "GET") {
        const { $schema: _schema, ...schema } = z.toJSONSchema(supplierBalanceQueryResponseSchema);
        responseSchema = schema;
      } else if (
        path === "/internal/v1/upstream-accounts/:accountId/provider-balance" &&
        method === "GET"
      ) {
        const { $schema: _schema, ...schema } = z.toJSONSchema(
          providerBalanceResponseSchema.extend({ config_revision: z.number().int().positive() }),
        );
        responseSchema = schema;
      } else if (path === ENTERPRISE_MEMBER_QUOTA_QUERY_PATH && method === "POST") {
        const { $schema: _schema, ...schema } = z.toJSONSchema(enterpriseMemberQuotaResponseSchema);
        responseSchema = schema;
      }
      const responseContent: Record<string, unknown> =
        path === "/metrics"
          ? { "text/plain": { schema: { type: "string" } } }
          : { "application/json": { schema: responseSchema } };
      if (inference) {
        responseContent["text/event-stream"] = { schema: { type: "string" } };
        responseContent["*/*"] = { schema: { type: "string", format: "binary" } };
      }
      const openapiPath = path.replace(/:([\w]+)/g, "{$1}");
      (paths[openapiPath] ??= {})[method.toLowerCase()] = {
        "x-stg-listener": listener,
        ...(path === "/metrics" ? { "x-stg-production-listener": "internal" } : {}),
        ...(role ? { "x-stg-role": role } : {}),
        security,
        ...(parameters.length ? { parameters } : {}),
        ...(Object.keys(requestContent).length
          ? { requestBody: { required: jsonBody?.required ?? true, content: requestContent } }
          : {}),
        responses: {
          "200": {
            description: videoPoll
              ? "Current task state. A successfully queried task may be failed or cancelled."
              : videoCancel
                ? "Task state after local cancellation. A completed task keeps its recorded state."
                : "Successful response",
            content: responseContent,
            ...(path === "/v1/chat/completions" && {
              headers: {
                "x-gateway-billing-status": {
                  description: "Pending customer settlement. No final cost is available.",
                  schema: { type: "string", const: "pending" },
                },
              },
            }),
          },
          ...(inference
            ? {
                "409": { $ref: "#/components/responses/InferenceConflict" },
                "502": { $ref: "#/components/responses/InferenceUpstreamFailure" },
              }
            : {}),
          ...(internal || apiKeyRequired ? { default: jsonError } : {}),
          ...(!internal && apiKeyRequired
            ? {
                "413": { $ref: "#/components/responses/BodyTooLarge" },
                "415": { $ref: "#/components/responses/UnsupportedRequestEncoding" },
                "429": { $ref: "#/components/responses/IngressRateLimited" },
                "503": { $ref: "#/components/responses/IngressUnavailable" },
              }
            : {}),
          ...(taskStatusPath ? { "404": { ...jsonError, description: "Task not found" } } : {}),
          ...(videoPoll
            ? {
                "400": { ...jsonError, description: "Upstream query input was rejected" },
                "502": { ...jsonError, description: "Upstream query or response failed" },
                "504": { ...jsonError, description: "Upstream query timed out" },
              }
            : {}),
          ...(path === "/readyz"
            ? {
                "503": {
                  description: "Dependency unavailable or draining",
                  content: responseContent,
                },
              }
            : {}),
        },
      };
    }
  }
} finally {
  await close();
}

const spec = {
  openapi: "3.1.0",
  info: {
    title: "Super Token Gateway",
    version: String(SCHEMA_VERSION),
    description:
      "Public and internal routes use separate listeners. Inference payloads and success responses depend on the endpoint protocol and provider adapter.",
  },
  paths,
  components: {
    responses: {
      InferenceConflict: {
        ...jsonError,
        description: "Idempotency conflict or replay",
        headers: { "x-should-retry": { schema: { type: "string", const: "false" } } },
      },
      InferenceUpstreamFailure: {
        ...jsonError,
        description:
          "Upstream request or metering failed. Do not repeat an operation when x-should-retry is false.",
        headers: { "x-should-retry": { schema: { type: "string", const: "false" } } },
      },
      BodyTooLarge: { description: "The request exceeds the configured body size limit" },
      UnsupportedRequestEncoding: {
        description: "Unsupported request Content-Encoding",
        headers: { "Accept-Encoding": { schema: { type: "string", const: "identity" } } },
      },
      IngressRateLimited: {
        description: "The IP, billing account, or upstream request quota is exhausted",
        headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } },
      },
      IngressUnavailable: {
        description:
          "An admission dependency or resource is unavailable. Inference cost limits return risk_budget_exhausted.",
        headers: { "Retry-After": { schema: { type: "integer", minimum: 1 } } },
      },
    },
    securitySchemes: {
      billingAccountBearer: bearerAuth,
      internalBearer: bearerAuth,
      anthropicKey: { type: "apiKey", in: "header", name: "x-api-key" },
      geminiHeaderKey: { type: "apiKey", in: "header", name: "x-goog-api-key" },
      geminiQueryKey: { type: "apiKey", in: "query", name: "key" },
    },
  },
};

const destination = new URL("../docs/openapi.json", import.meta.url);
const output = `${JSON.stringify(spec, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (JSON.stringify(await Bun.file(destination).json()) !== JSON.stringify(spec)) {
    throw new Error("OpenAPI is out of date. Run bun run openapi.");
  }
} else {
  await Bun.write(destination, output);
  const format = Bun.spawn([process.execPath, "fmt", "--no-script", fileURLToPath(destination)], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await format.exited) !== 0) throw new Error("OpenAPI formatting failed.");
}
