import { expect, test } from "bun:test";
import { resolveRequestReservationPolicy, type RequestReservationPolicy } from "../index.ts";

test("operation and channel arrays each match any selected value and both filters must match", () => {
  const policy: RequestReservationPolicy = {
    default_policy: { mode: "STRICT" },
    rules: [
      {
        id: "deepseek-text",
        name: "DeepSeek text",
        scope: { operation: ["chat", "messages"], channel_id: ["openai", "anthropic"] },
        policy: { mode: "REGULAR", trigger: "BOTH", max_clamped_output_tokens: 16_384 },
      },
    ],
  };
  const request = {
    billing_account_id: "customer",
    model: "deepseek-flash",
    upstream_account_id: "supplier",
    channel_id: "openai",
  };
  for (const operation of ["chat", "messages"] as const) {
    expect(resolveRequestReservationPolicy(policy, { ...request, operation })).toEqual({
      mode: { mode: "REGULAR", trigger: "BOTH", max_clamped_output_tokens: 16_384 },
      rule_ids: ["deepseek-text"],
    });
  }
  expect(
    resolveRequestReservationPolicy(policy, {
      ...request,
      operation: "messages",
      channel_id: "anthropic",
    }),
  ).toEqual({
    mode: { mode: "REGULAR", trigger: "BOTH", max_clamped_output_tokens: 16_384 },
    rule_ids: ["deepseek-text"],
  });
  expect(resolveRequestReservationPolicy(policy, { ...request, operation: "responses" })).toEqual({
    mode: { mode: "STRICT" },
    rule_ids: [],
  });
  expect(
    resolveRequestReservationPolicy(policy, {
      ...request,
      operation: "messages",
      channel_id: "other",
    }),
  ).toEqual({ mode: { mode: "STRICT" }, rule_ids: [] });
});

test("property: overlapping rules permit exactly the common funding sides and tightest cap in every order", () => {
  const scope = {
    billing_account_id: "customer",
    model: "m",
    operation: "chat",
    upstream_account_id: "supplier",
    channel_id: "channel",
  } as const;
  const modes = [
    { sides: 0, policy: { mode: "STRICT" } },
    { sides: 1, policy: { mode: "REGULAR", trigger: "CUSTOMER", max_clamped_output_tokens: 17 } },
    { sides: 2, policy: { mode: "REGULAR", trigger: "SUPPLIER", max_clamped_output_tokens: 11 } },
    { sides: 3, policy: { mode: "REGULAR", trigger: "BOTH", max_clamped_output_tokens: 13 } },
    { sides: 3, policy: { mode: "REGULAR", trigger: "BOTH" } },
  ] as const;
  const unrelated: RequestReservationPolicy["rules"][number] = {
    id: "excluded",
    name: "other",
    scope: { channel_id: ["other"] },
    policy: { mode: "STRICT" },
  };
  for (const a of modes)
    for (const b of modes)
      for (const c of modes) {
        const selected = [a, b, c];
        const common = a.sides & b.sides & c.sides;
        const rules: RequestReservationPolicy["rules"] = selected.map(({ policy }, i) => ({
          id: String(i),
          name: String(i),
          scope: { model: "m" },
          policy,
        }));
        const resolve = (active: typeof rules) =>
          resolveRequestReservationPolicy(
            {
              default_policy: { mode: "STRICT" },
              rules: [...active, unrelated],
            },
            scope,
          );
        const result = resolve(rules);
        const label = JSON.stringify(selected);
        expect(result.rule_ids, label).toEqual(["0", "1", "2"]);
        expect(resolve(rules.reverse()), label).toEqual(result);
        if (!common) expect(result.mode, label).toEqual({ mode: "STRICT" });
        else {
          const cap = [11, 13, 17].find((value) =>
            selected.some(
              ({ policy }) =>
                "max_clamped_output_tokens" in policy && policy.max_clamped_output_tokens === value,
            ),
          );
          expect(result.mode, label).toEqual({
            mode: "REGULAR",
            trigger: common === 1 ? "CUSTOMER" : common === 2 ? "SUPPLIER" : "BOTH",
            ...(cap !== undefined && { max_clamped_output_tokens: cap }),
          });
        }
      }
});

test("property: window fitting requires consent from every matching regular rule", () => {
  const scope = {
    model: "text",
    billing_account_id: "a",
    upstream_account_id: "u",
    channel_id: "c",
    operation: "chat",
  } as const;
  for (const first of [true, false, undefined]) {
    for (const second of [true, false, undefined]) {
      const policy: RequestReservationPolicy = {
        default_policy: { mode: "STRICT" },
        rules: [first, second].map((fit, index) => ({
          id: String(index),
          name: String(index),
          scope: { model: "text" },
          policy: { mode: "REGULAR", trigger: "CUSTOMER", fit_omitted_output_to_context: fit },
        })),
      };
      const { mode } = resolveRequestReservationPolicy(policy, scope);
      expect(mode.mode === "REGULAR" && !!mode.fit_omitted_output_to_context).toBe(
        first === true && second === true,
      );
    }
  }
});
