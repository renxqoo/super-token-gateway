import { isConversationalOperation, isPlainObject, type Operation } from "@gateway/ai/values";
import type { InferenceRequestDiagnostic } from "@gateway/ledger";

type ClientParameters = NonNullable<InferenceRequestDiagnostic["client_parameters"]>;
type Fields = { [key: string]: "number" | "boolean" | Set<string> | Fields };

const effort = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
const format = new Set(["text", "json_object", "json_schema"]);
const serviceTier = new Set([
  "auto",
  "default",
  "standard_only",
  "priority",
  "flex",
  "scale",
  "standard",
  "STANDARD",
  "PRIORITY",
  "FLEX",
]);
const thinkingConfig: Fields = { thinkingBudget: "number", thinking_budget: "number" };
const generationConfig: Fields = {
  maxOutputTokens: "number",
  max_output_tokens: "number",
  temperature: "number",
  topP: "number",
  top_p: "number",
  topK: "number",
  top_k: "number",
  thinkingConfig,
  thinking_config: thinkingConfig,
};

const fields: Fields = {
  stream: "boolean",
  stream_options: { include_usage: "boolean" },
  max_tokens: "number",
  max_completion_tokens: "number",
  max_output_tokens: "number",
  temperature: "number",
  top_p: "number",
  top_k: "number",
  frequency_penalty: "number",
  presence_penalty: "number",
  n: "number",
  seed: "number",
  logprobs: "boolean",
  top_logprobs: "number",
  store: "boolean",
  background: "boolean",
  reasoning_effort: effort,
  reasoning: { effort },
  output_config: { effort },
  thinking: { type: new Set(["enabled", "disabled", "adaptive"]), budget_tokens: "number" },
  response_format: { type: format },
  text: { format: { type: format } },
  service_tier: serviceTier,
  serviceTier,
  truncation: new Set(["auto", "disabled"]),
  generationConfig,
  generation_config: generationConfig,
};

function collect(
  source: Record<string, unknown>,
  allowed: Fields,
  prefix: string,
  result: ClientParameters,
) {
  for (const key of Object.keys(allowed)) {
    if (!Object.hasOwn(source, key)) continue;
    const rule = allowed[key]!;
    const value = source[key];
    const path = prefix + key;
    if (rule === "number") {
      if (typeof value === "number" && Math.abs(value) <= Number.MAX_SAFE_INTEGER)
        result[path] = value;
    } else if (rule === "boolean") {
      if (typeof value === "boolean") result[path] = value;
    } else if (rule instanceof Set) {
      if (typeof value === "string" && value.length <= 32 && rule.has(value)) result[path] = value;
    } else if (isPlainObject(value)) {
      collect(value, rule, path + ".", result);
    }
  }
}

export function summarizeClientParameters(
  operation: Operation,
  body: Record<string, unknown>,
): ClientParameters | undefined {
  if (!isConversationalOperation(operation) && operation !== "completions") return;
  const result: ClientParameters = {};
  collect(body, fields, "", result);
  return Object.keys(result).length ? result : undefined;
}
