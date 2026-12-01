import { expect, test } from "bun:test";
import { parseProviderJson } from "@gateway/protocol";
import { interpretAsyncTaskPoll, resolveProviderPlugin, upstreamProtocolFor } from "../index.ts";

test("only the exact expanded or normally rendered exponent error code selects a numeric task rule", () => {
  for (const exp of [21, 24, 30, 35]) {
    for (const coefficient of [1n, 3n, 7n]) {
      const expected = coefficient * 10n ** BigInt(exp);
      const exponentRule = coefficient.toString() + "e+" + exp;
      const classify = (literal: string, rule: string, deny?: string) => {
        const body = parseProviderJson(
          '{"status":"failed","error_code":' + literal + "}",
        ) as Record<string, unknown>;
        return interpretAsyncTaskPoll(body, {
          query_path: "/poll",
          refundable_system_error_codes: [rule],
          ...(deny !== undefined ? { non_refundable_error_codes: [deny] } : {}),
        });
      };
      for (const spelling of [expected.toString(), coefficient.toString() + "E" + exp]) {
        for (const rule of [expected.toString(), exponentRule]) {
          expect(classify(spelling, rule)).toEqual({
            status: "FAILED",
            evidence: "system_error",
            code: expected.toString(),
          });
          expect(classify(spelling, rule, exponentRule)).toEqual({
            status: "FAILED",
            evidence: "policy_or_client_error",
          });
          for (const neighbour of [expected - 1n, expected + 1n]) {
            expect(classify(neighbour.toString(), rule)).toEqual({
              status: "FAILED",
              evidence: "unknown",
            });
          }
        }
      }
    }
  }
});

test("failed tasks keep their status when a configured error field contains structured data", () => {
  for (const value of [{}, [], [123], { code: "REFUND" }, { details: { name: "REFUND" } }]) {
    for (const path of [["reason"], ["diagnostic", "code"], ["detail", "provider", "code"]]) {
      const classify = (code: unknown) => {
        let branch: unknown = code;
        for (const segment of path.toReversed()) branch = { [segment]: branch };
        return interpretAsyncTaskPoll(
          { status: "failed", ...(branch as Record<string, unknown>) },
          {
            query_path: "/poll",
            error_code_path: path.join("."),
            refundable_system_error_codes: ["REFUND"],
          },
        );
      };
      expect(classify("REFUND")).toEqual({
        status: "FAILED",
        evidence: "system_error",
        code: "REFUND",
      });
      expect(classify(value)).toEqual({ status: "FAILED", evidence: "unknown" });
    }
  }
});

test("a resolved private endpoint retains its declared conversation protocol", () => {
  const builtin = resolveProviderPlugin("openai", null, null)!;
  if (builtin.kind !== "DECLARATIVE") throw new Error("Expected declarative provider");
  for (const protocol of ["chat", "responses"] as const) {
    for (const stream of [false, true]) {
      for (const model of ["alpha", "group-4", "model.v2"]) {
        const resolved = {
          ...builtin,
          config: {
            ...builtin.config,
            endpoints: {
              responses: {
                protocol,
                stream_protocol: protocol,
                path: "/custom/${encoded_model}/infer",
                stream_path: "/stream/${encoded_model}/infer",
              },
            },
          },
        };
        const destination = (stream ? "/stream/" : "/custom/") + model + "/infer";
        expect(upstreamProtocolFor(resolved, "responses", model, stream, destination)).toBe(
          protocol,
        );
      }
    }
  }
});
