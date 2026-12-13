import type { Operation } from "@gateway/ai/values";

export type ReservationFundingSide = "CUSTOMER" | "SUPPLIER";

export type ReservationMode =
  | { mode: "STRICT" }
  | {
      mode: "REGULAR";
      trigger: ReservationFundingSide | "BOTH";
      fit_omitted_output_to_context?: boolean | undefined;
      max_clamped_output_tokens?: number | undefined;
    };

export type ReservationPolicyScope = {
  billing_account_id: string;
  model: string;
  operation: Operation;
  upstream_account_id: string;
  channel_id: string;
};

type ReservationRuleScope = {
  [K in keyof ReservationPolicyScope]?:
    | ReservationPolicyScope[K]
    | (K extends "operation" | "channel_id" ? ReservationPolicyScope[K][] : never)
    | undefined;
};

export type RequestReservationPolicy = {
  default_policy: ReservationMode;
  rules: {
    id: string;
    name: string;
    scope: ReservationRuleScope;
    policy: ReservationMode;
  }[];
};

export type PublishedRequestReservationPolicy = RequestReservationPolicy & { revision: number };

export const DEFAULT_REQUEST_RESERVATION_POLICY: RequestReservationPolicy = {
  default_policy: { mode: "REGULAR", trigger: "CUSTOMER" },
  rules: [],
};

export function permitsReservationClamp(mode: ReservationMode, side: ReservationFundingSide) {
  return mode.mode === "REGULAR" && (mode.trigger === "BOTH" || mode.trigger === side);
}

export function matchesReservationFilter(
  filter: string | readonly string[] | undefined,
  value: string,
): boolean {
  if (filter === undefined) return true;
  return typeof filter === "string" ? filter === value : filter.includes(value);
}

export function resolveRequestReservationPolicy(
  policy: RequestReservationPolicy = DEFAULT_REQUEST_RESERVATION_POLICY,
  scope: ReservationPolicyScope,
): { mode: ReservationMode; rule_ids: string[] } {
  const matches = policy.rules.filter((rule) =>
    Object.entries(scope).every(([key, value]) =>
      matchesReservationFilter(rule.scope[key as keyof ReservationPolicyScope], value),
    ),
  );
  if (matches.length === 0) return { mode: policy.default_policy, rule_ids: [] };
  const rule_ids = matches.map(({ id }) => id).sort();
  const customer = matches.every(({ policy }) => permitsReservationClamp(policy, "CUSTOMER"));
  const supplier = matches.every(({ policy }) => permitsReservationClamp(policy, "SUPPLIER"));
  if (!customer && !supplier) return { mode: { mode: "STRICT" }, rule_ids };
  const caps = matches.flatMap(({ policy }) =>
    policy.mode === "REGULAR" && policy.max_clamped_output_tokens !== undefined
      ? [policy.max_clamped_output_tokens]
      : [],
  );
  return {
    mode: {
      mode: "REGULAR",
      trigger: customer && supplier ? "BOTH" : customer ? "CUSTOMER" : "SUPPLIER",
      ...(matches.every(
        ({ policy }) => policy.mode === "REGULAR" && policy.fit_omitted_output_to_context,
      ) && {
        fit_omitted_output_to_context: true,
      }),
      ...(caps.length > 0 && { max_clamped_output_tokens: Math.min(...caps) }),
    },
    rule_ids,
  };
}
