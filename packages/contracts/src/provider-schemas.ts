import { z } from "zod";
import { operations, protocols } from "@gateway/ai/values";
import {
  isChatReasoningField,
  isProviderRuleHeader,
  type DeclarativeProviderConfig,
  type ProviderAdapterOverrides,
} from "@gateway/ai";
import { boundedHttpUrlSchema } from "./url.ts";
import { requestPolicySchema } from "./public.ts";
import {
  authSchemeSchema,
  errorMatchRuleSchema,
  providerNameSchema,
  responseTransformRuleSchema,
} from "./provider-auth-schemas.ts";
import {
  asyncTaskProviderConfigSchema,
  endpointTemplateSchema,
  mediaStreamImageSchema,
  mediaStreamTerminalSchema,
  modelListProbeSchema,
  pathOverrideObjectSchema,
  pricingAttributePathsSchema,
  safeEndpointPathSchema,
  streamFramingSchema,
  textInputControlsSchema,
  tokenCountSchema,
  upstreamProtocolObjectSchema,
  usageAliasRuleSchema,
  usageCachePartitionSchema,
  usageDialectSchema,
  wireDialectSchema,
} from "./provider-endpoint-schemas.ts";
import { modelProfileSchema, modelProfilesSchema } from "./provider-profile-schemas.ts";
import {
  binaryResponseSchema,
  bodyTransformRuleSchema,
  headerNameSchema,
  headerValueSchema,
  messagesCompatSchema,
  providerErrorDiagnosticsSchema,
  requestRuleSchema,
  safeFieldPathSchema,
  type ExactSchemaFor,
} from "./provider-rule-schemas.ts";

export { providerNameSchema };

const rawAdapterOverridesSchema = z
  .object({
    extra_headers: z.record(headerNameSchema, headerValueSchema).optional(),
    query_params: z.record(z.string().min(1).max(64), z.string().max(256)).optional(),
    path_override: z.union([safeEndpointPathSchema, pathOverrideObjectSchema]).optional(),
    upstream_protocol: z.union([z.enum(protocols), upstreamProtocolObjectSchema]).optional(),
    request_transforms: z.array(bodyTransformRuleSchema).max(64).optional(),
    request_rules: z.array(requestRuleSchema).max(32).optional(),
    token_count: tokenCountSchema.optional(),
    text_input_controls: textInputControlsSchema.optional(),
    pricing_attribute_paths: pricingAttributePathsSchema.optional(),
    model_profile: modelProfileSchema.optional(),
    response_transforms: z.array(responseTransformRuleSchema).max(64).optional(),
    error_rules: z.array(errorMatchRuleSchema).max(64).optional(),
    error_diagnostics: providerErrorDiagnosticsSchema.optional(),
    usage_aliases: z.array(usageAliasRuleSchema).max(32).optional(),
    usage_cache_partition: usageCachePartitionSchema.optional(),
    media_stream_terminal: mediaStreamTerminalSchema.optional(),
    media_stream_image: mediaStreamImageSchema.optional(),
    backfill_missing_reasoning_on_tool_turns: z.boolean().optional(),
    strip_custom_tool_type: z.boolean().optional(),
    messages_compat: messagesCompatSchema.optional(),
    binary_response: binaryResponseSchema.optional(),
    model_list_probe: modelListProbeSchema.optional(),
  })
  .strict();

const adapterOverridesSchema = rawAdapterOverridesSchema satisfies ExactSchemaFor<
  ProviderAdapterOverrides,
  z.output<typeof rawAdapterOverridesSchema>
>;

export const channelAdapterConfigSchema = adapterOverridesSchema;

export const routeAdapterOverridesSchema = adapterOverridesSchema.omit({
  model_list_probe: true,
});

const endpointKeySet = new Set<string>([...operations, "default"]);

const rawDeclarativeProviderConfigSchema = z
  .object({
    base_dialect: wireDialectSchema,
    usage_dialect: usageDialectSchema,
    stream_framing: streamFramingSchema.optional(),
    auth: authSchemeSchema,
    endpoints: z
      .record(z.string(), endpointTemplateSchema)
      .refine((rec) => Object.keys(rec).length > 0, {
        message: "endpoints must define at least one operation or default",
      })
      .refine((rec) => Object.keys(rec).every((k) => endpointKeySet.has(k)), {
        message: "endpoints contains unsupported operation key",
      }),
    extra_headers: z.record(headerNameSchema, headerValueSchema).optional(),
    model_field: safeFieldPathSchema.nullable().optional(),
    stream_field: safeFieldPathSchema.nullable().optional(),
    include_stream_usage_option: z.boolean().optional(),
    request_transforms: z.array(bodyTransformRuleSchema).max(64).optional(),
    request_rules: z.array(requestRuleSchema).max(32).optional(),
    token_count: tokenCountSchema.optional(),
    text_input_controls: textInputControlsSchema.optional(),
    pricing_attribute_paths: pricingAttributePathsSchema.optional(),
    model_profiles: modelProfilesSchema.optional(),
    response_transforms: z.array(responseTransformRuleSchema).max(64).optional(),
    error_rules: z.array(errorMatchRuleSchema).max(64).optional(),
    error_diagnostics: providerErrorDiagnosticsSchema.optional(),
    usage_aliases: z.array(usageAliasRuleSchema).max(32).optional(),
    usage_cache_partition: usageCachePartitionSchema.optional(),
    media_stream_terminal: mediaStreamTerminalSchema.optional(),
    media_stream_image: mediaStreamImageSchema.optional(),
    reasoning_field: safeFieldPathSchema
      .refine(
        (field) => field.includes(".") || isChatReasoningField(field),
        "Reasoning field conflicts with a Chat message field",
      )
      .optional(),
    backfill_missing_reasoning_on_tool_turns: z.boolean().optional(),
    strip_custom_tool_type: z.boolean().optional(),
    messages_compat: messagesCompatSchema.optional(),
    binary_response: binaryResponseSchema.optional(),
    model_list_probe: modelListProbeSchema.optional(),
    async_task_config: asyncTaskProviderConfigSchema.optional(),
  })
  .strict();

export const declarativeProviderConfigSchema =
  rawDeclarativeProviderConfigSchema satisfies ExactSchemaFor<
    DeclarativeProviderConfig,
    z.output<typeof rawDeclarativeProviderConfigSchema>
  >;

export const completeDeclarativeProviderConfigSchema = declarativeProviderConfigSchema
  .refine(
    ({ auth, request_rules }) =>
      !request_rules?.some((rule) =>
        Object.keys(rule.headers ?? {}).some((header) => !isProviderRuleHeader(header, auth)),
      ),
    "Conditional request rules cannot change the provider authentication headers",
  )
  .refine(
    ({ messages_compat, reasoning_field }) =>
      !messages_compat || isChatReasoningField(reasoning_field),
    {
      path: ["messages_compat"],
      message: "messages_compat requires a single-segment reasoning_field",
    },
  );

export const previewProviderSchema = z
  .object({
    provider: providerNameSchema,
    base_url: boundedHttpUrlSchema(1000),
    operation: z.enum(operations).default("chat"),
    upstream_model: z.string().min(1).max(200),
    stream: z.boolean().default(false),
    client_body: z.record(z.string(), z.unknown()).optional(),
    probe_sample: z
      .literal(true)
      .describe("Generate a probe request instead of supplying client_body")
      .optional(),
    channel_adapter_config: channelAdapterConfigSchema.optional(),
    adapter_overrides: routeAdapterOverridesSchema.optional(),
    output_bound: z.number().int().positive().optional(),
    request_policy: requestPolicySchema.optional(),
    mock_upstream_response: z
      .object({
        status: z.number().int().min(100).max(599).default(200),
        headers: z.record(z.string(), z.string()).optional(),
        body: z.record(z.string(), z.unknown()),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((body) => (body.client_body !== undefined) !== (body.probe_sample === true), {
    message: "Supply either client_body or probe_sample",
  })
  .meta({ oneOf: [{ required: ["client_body"] }, { required: ["probe_sample"] }] });
