import type { Protocol } from "./values.ts";

export type ParameterPolicy = {
  allowed_parameters?: string[] | undefined;
  blocked_parameters?: string[] | undefined;
  parameter_ranges?:
    Record<string, { minimum?: number | undefined; maximum?: number | undefined }> | undefined;
  parameter_values?: Record<string, string[]> | undefined;
};

export type ReasoningProfile =
  | { kind: "unsupported" }
  | ({ adaptive_by_default?: boolean | undefined } & (
      | {
          kind: "effort";
          values?: string[] | undefined;
          adaptive?: boolean | undefined;
          can_disable?: boolean | undefined;
          chat_disable_via?: "thinking_disabled" | undefined;
        }
      | { kind: "level"; values: string[] }
      | {
          kind: "budget";
          minimum: number;
          can_disable: boolean;
          budgets?: Record<string, number> | undefined;
        }
    ));

type AliasValue = string | boolean | null;

export type RequestParameterAlias = { source: string; target: string } & (
  | { when?: undefined; value?: undefined }
  | { when: AliasValue | Record<string, AliasValue>; value: AliasValue }
);

export type ProviderModelProfile = {
  reasoning?: ReasoningProfile | undefined;
  reasoning_by_protocol?: Partial<Record<Protocol, ReasoningProfile>> | undefined;
  request_aliases?: Partial<Record<Protocol, RequestParameterAlias[]>> | undefined;
  parameters?: Partial<Record<Protocol, ParameterPolicy>> | undefined;
  conditional_parameters?: Partial<Record<Protocol, ConditionalParameterPolicy[]>> | undefined;
};

export type ConditionalParameterPolicy = {
  path: string;
  values: string[];
  policy: ParameterPolicy;
};
