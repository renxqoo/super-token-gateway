import { z } from "zod";
import { requestPolicySchema } from "@gateway/contracts";
import { protocols } from "@gateway/ai/values";
import { DEFAULT_WEBHOOK_BUFFER_BYTES } from "@gateway/plugin-engine";
import {
  headerNameSchema,
  headerValueSchema,
  providerNameSchema,
  declarativeProviderConfigSchema,
  wasmProviderConfigSchema,
  channelAdapterConfigSchema,
  routeAdapterOverridesSchema,
} from "./internal-provider-schemas.ts";
import { pluginStepSchema } from "./internal-catalog-schemas.ts";
import { operationEnum } from "./internal-request.ts";

const webhookConfigSchema = z
  .object({
    url: z.url().max(1000),
    headers: z.record(headerNameSchema, headerValueSchema).optional(),
    timeout_ms: z.number().int().min(50).max(30_000).optional(),
    stream_mode: z.enum(["HOLD_UNTIL_APPROVED", "STREAM_AND_CUTOFF"]).optional(),
    window_chars: z.number().int().min(1).max(4096).optional(),
    window_ms: z.number().int().min(10).max(5_000).optional(),
    max_buffer_bytes: z.number().int().min(64).max(16384).optional(),
    overlap_bytes: z
      .number()
      .int()
      .min(0)
      .max(8192)
      .describe(
        "UTF-8 overlap for HOLD_UNTIL_APPROVED with on_stream_chunk. Defaults to zero and must be at most half of max_buffer_bytes.",
      )
      .optional(),
    max_concurrency: z.number().int().min(1).max(256).optional(),
    max_response_bytes: z
      .number()
      .int()
      .min(1024)
      .max(4 * 1024 * 1024)
      .optional(),
    failure_policy: z.enum(["FAIL_CLOSED", "FAIL_OPEN"]).optional(),
    charge_policy: z.enum(["CHARGE_CUSTOMER", "PLATFORM_ABSORB"]).optional(),
    circuit_failure_threshold: z.number().int().min(1).max(100).optional(),
    circuit_open_ms: z.number().int().min(1000).max(300_000).optional(),
  })
  .strict()
  .refine(
    ({ overlap_bytes, stream_mode }) => !overlap_bytes || stream_mode !== "STREAM_AND_CUTOFF",
    {
      path: ["overlap_bytes"],
      message: "overlap_bytes requires HOLD_UNTIL_APPROVED",
    },
  )
  .refine(
    ({ overlap_bytes = 0, max_buffer_bytes = DEFAULT_WEBHOOK_BUFFER_BYTES }) =>
      overlap_bytes * 2 <= max_buffer_bytes,
    {
      path: ["overlap_bytes"],
      message: "overlap_bytes must not exceed half of max_buffer_bytes",
    },
  );

export const pluginCapabilities = ["CONTENT", "PROVIDER", "TOKENIZER"] as const;

const tokenizerProfileSchema = z
  .object({
    provider: providerNameSchema,
    upstream_model: z.string().min(1).max(200),
    model_revision: z.string().min(1).max(200),
    protocol: z.enum(["chat", "messages", "responses", "gemini"]),
    template_sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

const tokenizerSequenceSchema = z
  .object({
    kind: z.enum([
      "text",
      "refusal",
      "reasoning",
      "reasoning_summary",
      "tool_name",
      "tool_arguments",
    ]),
    index: z.number().int().nonnegative(),
    part: z.number().int().nonnegative(),
    text: z.string().max(65536),
  })
  .strict();

const pluginManifestSchema = z
  .object({
    hooks: z
      .array(z.enum(["on_request", "on_response", "on_stream_chunk", "on_stream_end"]))
      .max(4)
      .optional(),
    max_memory_bytes: z
      .number()
      .int()
      .min(65_536)
      .max(64 * 1024 * 1024)
      .optional(),
    fuel_budget: z.number().int().min(10_000).max(50_000_000).optional(),
    fuel_per_byte: z.number().int().min(0).max(5_000).optional(),
    max_input_bytes: z
      .number()
      .int()
      .min(1024)
      .max(4 * 1024 * 1024)
      .optional(),
    tokenizer: tokenizerProfileSchema.optional(),
    deterministic_text_only: z.boolean().optional(),
    window_bytes: z.number().int().min(0).max(4096).optional(),
    charge_policy: z.enum(["CHARGE_CUSTOMER", "PLATFORM_ABSORB"]).optional(),
    failure_policy: z.enum(["FAIL_CLOSED", "FAIL_OPEN"]).optional(),
  })
  .strict();

export const upsertPluginSchema = z
  .object({
    id: z.uuid().optional(),
    name: providerNameSchema,
    version: z.string().min(1).max(64),
    capability: z.enum(pluginCapabilities).default("CONTENT"),
    kind: z.enum(["WASM", "WEBHOOK", "DECLARATIVE"]),
    wasm_bytes_base64: z.string().min(4).optional(),
    webhook_config: webhookConfigSchema.nullable().optional(),
    provider_config: z
      .union([declarativeProviderConfigSchema, wasmProviderConfigSchema])
      .nullable()
      .optional(),
    signature: z.string().max(1024).nullable().optional(),
    signing_key_id: z.string().max(120).nullable().optional(),
    manifest: pluginManifestSchema.default({}),
  })
  .strict();

export const installBuiltinPluginSchema = z
  .object({
    signature: z.string().max(1024).nullable().optional(),
    signing_key_id: z.string().max(120).nullable().optional(),
    manifest: pluginManifestSchema.optional(),
    provider_config: declarativeProviderConfigSchema.partial().optional(),
  })
  .strict();

export const pluginReleaseSchema = z
  .object({
    id: z.uuid(),
    expected_epoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    targets: z
      .array(
        z.union([
          z.object({ channel_id: z.uuid(), adapter_version_id: z.uuid() }).strict(),
          z.object({ plugin_id: z.uuid() }).strict(),
          z
            .object({ route_id: z.uuid(), plugin_pipeline: z.array(pluginStepSchema).max(20) })
            .strict(),
        ]),
      )
      .min(1)
      .max(50),
    samples: z
      .record(
        z.uuid(),
        z
          .object({
            request: z.record(z.string(), z.unknown()).optional(),
            response: z.record(z.string(), z.unknown()).optional(),
            parameter_cases: z
              .array(
                z
                  .object({
                    operation: z.enum(protocols),
                    upstream_model: z.string().min(1).max(150).optional(),
                    stream: z.boolean().default(false),
                    request: z.record(z.string(), z.unknown()),
                    expected_aliases: z.array(z.string().min(1).max(64)).max(32),
                    expected_dropped_fields: z
                      .array(z.string().min(1).max(128))
                      .max(32)
                      .default([]),
                  })
                  .strict(),
              )
              .min(1)
              .max(16)
              .optional(),
            event: z
              .object({ name: z.string().max(256), data: z.string().max(65_536) })
              .strict()
              .optional(),
            text: z.string().max(65_536).optional(),
            webhook_reply: z.record(z.string(), z.unknown()).optional(),
            tokenizer: z
              .array(
                z
                  .object({
                    scope: z.enum(["completed", "interrupted"]),
                    request: z.string().min(2).max(65536),
                    output_sequences: z.array(tokenizerSequenceSchema).min(1).max(128),
                    chat_finish_reasons: z
                      .array(
                        z
                          .object({
                            index: z.number().int().nonnegative(),
                            reason: z.string().min(1).max(80),
                          })
                          .strict(),
                      )
                      .max(128)
                      .optional(),
                    input_tokens: z.number().int().positive(),
                    output_tokens: z.number().int().positive(),
                  })
                  .strict(),
              )
              .min(2)
              .max(16)
              .optional(),
          })
          .strict(),
      )
      .default({}),
  })
  .strict();

export const rollbackPluginReleaseSchema = z
  .object({
    id: z.uuid(),
    expected_epoch: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    samples: pluginReleaseSchema.shape.samples,
  })
  .strict();

export const testPluginSchema = z
  .object({
    hook: z.enum(["on_request", "on_response", "on_stream_chunk", "on_stream_end"]),
    text: z.string().max(65_536),
    model: z.string().min(1).max(150).default("test-model"),
    operation: operationEnum.default("chat"),
  })
  .strict();

export const previewProviderSchema = z
  .object({
    provider: providerNameSchema.optional(),
    adapter_version_id: z.uuid().optional(),
    base_url: z.url().max(1000),
    operation: operationEnum.default("chat"),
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
  .refine(
    ({ provider, adapter_version_id }) =>
      (provider !== undefined) !== (adapter_version_id !== undefined),
    {
      message: "Choose an adapter version or a built-in preview preset",
    },
  )
  .refine((body) => (body.client_body !== undefined) !== (body.probe_sample === true), {
    message: "Supply either client_body or probe_sample",
  })
  .meta({ oneOf: [{ required: ["client_body"] }, { required: ["probe_sample"] }] });
