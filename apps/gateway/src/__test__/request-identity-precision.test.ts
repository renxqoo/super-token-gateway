import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test("normal Chat seed integers retain the persisted v1 request fingerprint across decimal spellings", async () => {
  for (const [literal, canonicalSeed] of [
    ["9007199254740992", "9007199254740992"],
    ["9007199254740992.0", "9007199254740992"],
    ["9007199254740993", "9007199254740993e0"],
    ["90071992547409930e-1", "9007199254740993e0"],
    ["9007199254740994", "9007199254740994"],
  ]) {
    const body = (seed: string) =>
      `{"messages":[{"content":"Hi","role":"user"}],"model":"test-chat","seed":${seed}}`;
    const result = await invokeInference(jsonBody, {
      rawJsonBody: body(literal!),
      headers: { "idempotency-key": "precision" },
    });
    expect(result.status).toBe(200);
    const identity = result.checkedIdentity;
    if (!identity) throw new Error("Ledger did not receive a replay lookup");
    const persisted = `{"billing_account_id":"${identity.account}","body":${body(canonicalSeed!)},"model":"test-chat","operation":"chat"}`;
    expect(identity.fingerprint, literal).toBe(
      "v1:" + createHash("sha256").update(persisted).digest("hex"),
    );
  }
});
