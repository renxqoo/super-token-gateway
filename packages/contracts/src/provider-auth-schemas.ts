import { providerNameSchema } from "./url.ts";
import { z } from "zod";
import { providerHealthScopes, providerRetryKinds } from "@gateway/ai/values";
import type { AuthSchemeConfig, ErrorMatchRule, ResponseTransformRule } from "@gateway/ai";
import {
  headerNameSchema,
  headerValueSchema,
  safeFieldPathSchema,
  type ExactDiscriminatedUnionSchemaFor,
  type ExactSchemaFor,
} from "./provider-rule-schemas.ts";

export { providerNameSchema };

function readRepeatingQuantifier(
  pattern: string,
  pos: number,
): { end: number; repeating: boolean; variable: boolean; unbounded: boolean } | null {
  const ch = pattern[pos];
  if (ch === "*" || ch === "+") {
    const end = pattern[pos + 1] === "?" ? pos + 2 : pos + 1;
    return { end, repeating: true, variable: true, unbounded: true };
  }
  if (ch === "?") {
    const end = pattern[pos + 1] === "?" ? pos + 2 : pos + 1;
    return { end, repeating: false, variable: true, unbounded: false };
  }
  if (ch === "{") {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
    if (!match) return null;
    const min = Number(match[1]);
    const hasComma = match[0].includes(",");
    const max = hasComma ? (match[2] === "" ? Infinity : Number(match[2])) : min;
    const next = pos + match[0].length;
    const end = pattern[next] === "?" ? next + 1 : next;
    return { end, repeating: max > 1, variable: min !== max, unbounded: max === Infinity };
  }
  return null;
}

function isSafeRegexPattern(pattern: string): boolean {
  const stack: { hasQuantifier: boolean; hasAlternation: boolean }[] = [
    { hasQuantifier: false, hasAlternation: false },
  ];
  let inClass = false;
  let unboundedCount = 0;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "\\") {
      const next = pattern[i + 1];
      if (!inClass && next !== undefined && ((next >= "1" && next <= "9") || next === "k")) {
        return false;
      }
      i++;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "(") {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      if (pattern[i + 1] === "?") {
        const prefix = pattern.slice(i + 2);
        if (prefix.startsWith("<=") || prefix.startsWith("<!")) {
          i += 3;
        } else if (prefix.startsWith("<")) {
          const close = pattern.indexOf(">", i + 3);
          if (close === -1) return false;
          i = close;
        } else if (prefix.startsWith(":") || prefix.startsWith("=") || prefix.startsWith("!")) {
          i += 2;
        }
      }
      continue;
    }
    if (ch === "|") {
      stack[stack.length - 1]!.hasAlternation = true;
      continue;
    }
    if (ch === ")") {
      if (stack.length === 1) return false;
      const closed = stack.pop()!;
      const parent = stack[stack.length - 1]!;
      const quant = readRepeatingQuantifier(pattern, i + 1);
      if (quant?.unbounded && ++unboundedCount > 2) return false;
      if (quant?.repeating) {
        if (closed.hasQuantifier || closed.hasAlternation) return false;
        parent.hasQuantifier = true;
        i = quant.end - 1;
      } else {
        if (closed.hasQuantifier || quant?.variable) parent.hasQuantifier = true;
        if (closed.hasAlternation) parent.hasAlternation = true;
        if (quant) i = quant.end - 1;
      }
      continue;
    }
    const quant = readRepeatingQuantifier(pattern, i);
    if (quant) {
      if (quant.unbounded && ++unboundedCount > 2) return false;
      if (quant.repeating || quant.variable) stack[stack.length - 1]!.hasQuantifier = true;
      i = quant.end - 1;
    }
  }
  return !inClass && stack.length === 1;
}

export const safeRegexSchema = z
  .string()
  .min(1)
  .max(128)
  .superRefine((val, ctx) => {
    if (!isSafeRegexPattern(val)) {
      ctx.addIssue({
        code: "custom",
        message: "Nested quantifiers, quantified alternations, and backreferences are not allowed",
      });
      return;
    }
    try {
      new RegExp(val);
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid regular expression" });
    }
  });

const rawAuthSchemeSchema = z.discriminatedUnion("scheme", [
  z.object({ scheme: z.literal("none") }).strict(),
  z.object({ scheme: z.literal("bearer") }).strict(),
  z
    .object({
      scheme: z.literal("header"),
      header_name: headerNameSchema,
      prefix: headerValueSchema.optional(),
    })
    .strict(),
  z
    .object({
      scheme: z.literal("query"),
      param_name: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
    })
    .strict(),
  z
    .object({
      scheme: z.literal("azure_key"),
      default_api_version: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}(?:-preview)?$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      scheme: z.literal("aws_sigv4"),
      service: z.string().regex(/^[a-z0-9-]{1,64}$/),
    })
    .strict(),
  z.object({ scheme: z.literal("gcp_vertex_oauth") }).strict(),
  z
    .object({
      scheme: z.literal("hmac_sha256"),
      signature_header: headerNameSchema,
      timestamp_header: headerNameSchema,
      key_id_header: headerNameSchema.optional(),
      signature_prefix: headerValueSchema.optional(),
      encoding: z.enum(["hex", "base64"]).optional(),
    })
    .strict(),
]);

export const authSchemeSchema = rawAuthSchemeSchema satisfies ExactDiscriminatedUnionSchemaFor<
  AuthSchemeConfig,
  z.output<typeof rawAuthSchemeSchema>,
  "scheme"
>;

const rawResponseTransformRuleSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("rename"),
      from: safeFieldPathSchema,
      to: safeFieldPathSchema,
      overwrite: z.boolean().optional(),
    })
    .strict(),
  z.object({ op: z.literal("drop"), path: safeFieldPathSchema }).strict(),
  z
    .object({ op: z.literal("set_default"), path: safeFieldPathSchema, value: z.unknown() })
    .strict(),
]);

export const responseTransformRuleSchema =
  rawResponseTransformRuleSchema satisfies ExactDiscriminatedUnionSchemaFor<
    ResponseTransformRule,
    z.output<typeof rawResponseTransformRuleSchema>,
    "op"
  >;

const rawErrorMatchRuleSchema = z
  .object({
    when_http_status: z.array(z.number().int().min(100).max(599)).min(1).max(20).optional(),
    path: safeFieldPathSchema,
    equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
    not_equals: z.union([z.string(), z.number(), z.boolean()]).optional(),
    in: z
      .array(z.union([z.string(), z.number()]))
      .min(1)
      .max(64)
      .optional(),
    regex: safeRegexSchema.optional(),
    retry_kind: z.enum(providerRetryKinds),
    health_scope: z.enum(providerHealthScopes).optional(),
    execution: z.literal("NOT_EXECUTED").optional(),
    http_status: z.number().int().min(400).max(599).optional(),
    message_path: safeFieldPathSchema.optional(),
    retry_after_path: safeFieldPathSchema.optional(),
  })
  .strict()
  .refine(
    (r) =>
      r.execution === undefined ||
      (r.regex === undefined &&
        r.not_equals === undefined &&
        (r.equals !== undefined || r.in !== undefined)),
    { message: "An execution assertion requires exact provider error code matching" },
  )
  .refine(
    (r) =>
      r.equals !== undefined ||
      r.not_equals !== undefined ||
      r.in !== undefined ||
      r.regex !== undefined,
    {
      message: "error_rules entry must specify equals, not_equals, in, or regex",
    },
  );

export const errorMatchRuleSchema = rawErrorMatchRuleSchema satisfies ExactSchemaFor<
  ErrorMatchRule,
  z.output<typeof rawErrorMatchRuleSchema>
>;
