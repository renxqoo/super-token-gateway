import { z } from "zod";
import { audioInputFormats, audioInputProtocols, protocols } from "@gateway/ai/values";
import {
  validRequestParameterAlias,
  type ProviderModelProfile,
  type ReasoningProfile,
} from "@gateway/ai";
import { upstreamParameterPolicySchema } from "./public.ts";
import { safeFieldPathSchema } from "./provider-rule-schemas.ts";
import type { ExactDiscriminatedUnionSchemaFor, ExactSchemaFor } from "./schema-parity.ts";

const effortNameSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/);
const rawReasoningProfileSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("unsupported") }).strict(),
  z
    .object({
      kind: z.literal("effort"),
      values: z.array(effortNameSchema).max(32).optional(),
      adaptive: z.boolean().optional(),
      can_disable: z.boolean().optional(),
      chat_disable_via: z.literal("thinking_disabled").optional(),
      adaptive_by_default: z.boolean().optional(),
    })
    .strict()
    .refine((profile) => {
      const supportsNone = profile.values?.includes("none");
      return (
        (profile.can_disable === undefined ||
          supportsNone === undefined ||
          profile.can_disable === supportsNone) &&
        (!profile.chat_disable_via || (profile.can_disable !== false && supportsNone !== false))
      );
    }),
  z
    .object({
      kind: z.literal("level"),
      adaptive_by_default: z.boolean().optional(),
      values: z
        .array(z.enum(["minimal", "low", "medium", "high", "xhigh"]))
        .min(1)
        .max(5),
    })
    .strict(),
  z
    .object({
      kind: z.literal("budget"),
      adaptive_by_default: z.boolean().optional(),
      minimum: z.number().int().min(1).max(2_147_483_647),
      can_disable: z.boolean(),
      budgets: z
        .record(effortNameSchema, z.number().int().min(1).max(2_147_483_647))
        .refine((values) => Object.keys(values).length <= 35 && !Object.hasOwn(values, "none"))
        .optional(),
    })
    .strict()
    .refine((profile) =>
      Object.values(profile.budgets ?? {}).every((value) => value >= profile.minimum),
    ),
]);

const reasoningProfileSchema = rawReasoningProfileSchema satisfies ExactDiscriminatedUnionSchemaFor<
  ReasoningProfile,
  z.output<typeof rawReasoningProfileSchema>,
  "kind"
>;

const aliasNameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const aliasValueSchema = z.union([z.string().max(200), z.boolean(), z.null()]);
const aliasEndpointFields = { source: aliasNameSchema, target: safeFieldPathSchema };
type RequestAliasContract = NonNullable<
  NonNullable<ProviderModelProfile["request_aliases"]>["chat"]
>[number];
const rawDirectAliasSchema = z.object(aliasEndpointFields).strict();
const rawConditionalAliasSchema = z
  .object({
    ...aliasEndpointFields,
    when: z.union([
      aliasValueSchema,
      z.record(aliasNameSchema, aliasValueSchema).refine((value) => {
        const count = Object.keys(value).length;
        return count >= 1 && count <= 8;
      }),
    ]),
    value: aliasValueSchema,
  })
  .strict();
const requestAliasSchema = z.union([
  rawDirectAliasSchema satisfies ExactSchemaFor<
    { source: string; target: string },
    z.output<typeof rawDirectAliasSchema>
  >,
  rawConditionalAliasSchema satisfies ExactSchemaFor<
    Extract<RequestAliasContract, { when: string | boolean | null | Record<string, unknown> }>,
    z.output<typeof rawConditionalAliasSchema>
  >,
]);

const requestAliasesSchema = z
  .partialRecord(z.enum(protocols), z.array(requestAliasSchema).max(32))
  .superRefine((aliases, ctx) => {
    for (const protocol of protocols) {
      const sources = new Set<string>();
      for (const [index, rule] of (aliases[protocol] ?? []).entries()) {
        if (sources.has(rule.source) || !validRequestParameterAlias(protocol, rule)) {
          ctx.addIssue({
            code: "custom",
            path: [protocol, index],
            message: "Alias source must be unique and the target must be a supported parameter",
          });
        }
        sources.add(rule.source);
      }
    }
  });

const rawConditionalParameterPolicySchema = z
  .object({
    path: safeFieldPathSchema,
    values: z.array(z.string().min(1).max(200)).min(1).max(32),
    policy: upstreamParameterPolicySchema,
  })
  .strict();

const conditionalParameterPolicySchema =
  rawConditionalParameterPolicySchema satisfies ExactSchemaFor<
    NonNullable<NonNullable<ProviderModelProfile["conditional_parameters"]>["chat"]>[number],
    z.output<typeof rawConditionalParameterPolicySchema>
  >;

const imageEndpointSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    const url = URL.parse(value);
    return url?.protocol === "https:" && value === url.origin + url.pathname;
  }, "Expected a canonical HTTPS endpoint without credentials, query or fragment");

const imageInputBoundSchema = z
  .object({
    max_tokens_per_image: z.number().int().positive().max(2147483647),
    endpoints: z.array(imageEndpointSchema).min(1).max(32).optional(),
  })
  .strict();

const rawModelProfileSchema = z
  .object({
    reasoning: reasoningProfileSchema.optional(),
    input_image_tokens: z.partialRecord(z.enum(protocols), imageInputBoundSchema).optional(),
    input_audio_formats: z
      .partialRecord(
        z.enum(audioInputProtocols),
        z.array(z.enum(audioInputFormats)).max(audioInputFormats.length),
      )
      .optional(),
    reasoning_by_protocol: z.partialRecord(z.enum(protocols), reasoningProfileSchema).optional(),
    request_aliases: requestAliasesSchema.optional(),
    parameters: z.partialRecord(z.enum(protocols), upstreamParameterPolicySchema).optional(),
    conditional_parameters: z
      .partialRecord(z.enum(protocols), z.array(conditionalParameterPolicySchema).max(32))
      .optional(),
  })
  .strict();

export const modelProfileSchema = rawModelProfileSchema satisfies ExactSchemaFor<
  ProviderModelProfile,
  z.output<typeof rawModelProfileSchema>
>;

export const modelProfilesSchema = z
  .record(z.string().regex(/^(?:\*|[A-Za-z0-9][A-Za-z0-9_./:@-]{0,199})$/), modelProfileSchema)
  .refine((values) => Object.keys(values).length <= 160);
