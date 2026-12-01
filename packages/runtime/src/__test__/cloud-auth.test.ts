import { expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import {
  VertexTokens,
  applyAuthToRequest,
  awsAmzDate,
  awsSigningKey,
  signAwsRequest,
  validateAuthCredentials,
} from "../cloud-auth.ts";

test("Azure API version follows URL, credential and plugin precedence for every presence combination", async () => {
  for (const urlVersion of [undefined, "2025-04-01"]) {
    for (const credential of [undefined, "2025-03-01"]) {
      for (const plugin of [undefined, "2025-01-01-preview"]) {
        const url = new URL("https://fixture.example.test/invoke?region=north");
        if (urlVersion) url.searchParams.set("api-version", urlVersion);
        const headers = new Headers();
        await applyAuthToRequest({
          auth: { scheme: "azure_key", ...(plugin ? { default_api_version: plugin } : {}) },
          url,
          headers,
          secret: credential
            ? JSON.stringify({ apiKey: "test-key", apiVersion: credential })
            : "test-key",
          body: new Uint8Array(),
          vertexTokens: new VertexTokens(),
          signal: new AbortController().signal,
        });
        expect(url.searchParams.get("api-version")).toBe(
          urlVersion ?? credential ?? plugin ?? null,
        );
        expect(url.searchParams.get("region")).toBe("north");
        expect(headers.get("api-key")).toBe("test-key");
      }
    }
  }
});
test("Vertex signs service-account assertions and coalesces refresh before token expiry", async () => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const secret = JSON.stringify({
    type: "service_account",
    client_email: "fixture@example.invalid",
    private_key: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  });
  let now = Date.now(),
    calls = 0;
  const tokens = new VertexTokens(
    async (url, init) => {
      expect(url.href).toBe("https://oauth2.googleapis.com/token");
      calls++;
      const assertion = new URLSearchParams(String(init.body)).get("assertion")!;
      const parts = assertion.split(".");
      expect(
        verify(
          "RSA-SHA256",
          Buffer.from(`${parts[0]}.${parts[1]}`),
          pair.publicKey,
          Buffer.from(parts[2]!, "base64url"),
        ),
      ).toBe(true);
      const claims = JSON.parse(Buffer.from(parts[1]!, "base64url").toString());
      expect(claims.iss).toBe("fixture@example.invalid");
      expect(claims.aud).toBe(url.href);
      expect(claims.exp - claims.iat).toBe(3600);
      return Response.json({
        access_token: `token-${calls}`,
        token_type: "Bearer",
        expires_in: 3600,
      });
    },
    () => now,
  );
  expect(
    await Promise.all(
      Array.from({ length: 8 }, () => tokens.get(secret, new AbortController().signal)),
    ),
  ).toEqual(Array(8).fill("token-1"));
  expect(calls).toBe(1);
  now += 3550 * 1000;
  expect(await tokens.get(secret, new AbortController().signal)).toBe("token-2");
  expect(calls).toBe(2);
});

test("Vertex rejects expired access tokens and malformed service-account credentials", () => {
  expect(() =>
    validateAuthCredentials(
      { scheme: "gcp_vertex_oauth" },
      JSON.stringify({ access_token: "expired", expires_at: "2000-01-01" }),
    ),
  ).toThrow();
  expect(() =>
    validateAuthCredentials(
      { scheme: "gcp_vertex_oauth" },
      JSON.stringify({ type: "service_account", client_email: "invalid", private_key: "invalid" }),
    ),
  ).toThrow();
});

test("Bedrock signing binds payload, session, region and encoded model path", () => {
  const url = new URL(
    "https://bedrock-runtime.us-east-1.amazonaws.com/model/anthropic.claude-fixture%3A0/invoke",
  );
  const headers = new Headers({ "content-type": "application/json" });
  const amzDate = awsAmzDate(new Date("2026-01-01T00:00:00Z"));
  signAwsRequest(url, "{}", headers, {
    accessKeyId: "AKIDEXAMPLE",
    sessionToken: "SESSION",
    region: "us-east-1",
    service: "bedrock",
    amzDate,
    signingKey: awsSigningKey("SECRET", amzDate.slice(0, 8), "us-east-1", "bedrock"),
  });
  expect(headers.get("authorization")).toContain(
    "Credential=AKIDEXAMPLE/20260101/us-east-1/bedrock/aws4_request",
  );
  expect(headers.get("authorization")).toContain(
    "Signature=a03e43a6b86536546f0d3f0a4875646843e6ef7593cadca51e4f8b1372bfc507",
  );
  expect(headers.get("x-amz-security-token")).toBe("SESSION");
  expect(headers.get("x-amz-content-sha256")).toBe(
    "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
  );
});

test("AWS signing binds the GET method of an empty-body task status query", () => {
  const headers = new Headers();
  const amzDate = "20260101T000000Z";
  signAwsRequest(
    new URL("https://provider.example.test/jobs/fixture?task_id=upstream"),
    new Uint8Array(),
    headers,
    {
      accessKeyId: "AKIDEXAMPLE",
      region: "us-east-1",
      service: "bedrock",
      amzDate,
      signingKey: awsSigningKey("SECRET", "20260101", "us-east-1", "bedrock"),
    },
    "GET",
  );
  expect(headers.get("authorization")).toContain(
    "Signature=e86f126a1fe92c17b3a1353954be4d6ffdacc8b8cdcc5e7f6fab9516bffe3ca0",
  );
});
