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
test.each([
  [1, 3_540_000],
  [2, 3_540_001],
  [8, 3_550_000],
])(
  "property: Vertex isolates credentials and merges %i refreshes when the token is %i ms old",
  async (concurrency, refreshAt) => {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const accounts = ["first@example.invalid", "second@example.invalid"];
    const credentials = accounts.map((client_email) =>
      JSON.stringify({
        type: "service_account",
        client_email,
        private_key: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      }),
    );
    const initial = Date.UTC(2026, 0, 10);
    let now = initial;
    const exchangeCalls = new Map<string, number>();
    let complete = Promise.withResolvers<void>();
    const tokens = new VertexTokens(
      async (url, init) => {
        expect(url.href).toBe("https://oauth2.googleapis.com/token");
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
        expect(accounts).toContain(claims.iss);
        expect(claims.aud).toBe(url.href);
        expect(claims.exp - claims.iat).toBe(3600);
        const call = (exchangeCalls.get(claims.iss) ?? 0) + 1;
        exchangeCalls.set(claims.iss, call);
        await complete.promise;
        return Response.json({
          access_token: `${claims.iss}-${call}`,
          token_type: "Bearer",
          expires_in: 3600,
        });
      },
      () => now,
    );
    const requestTokens = () =>
      Promise.all(
        credentials.flatMap((secret) =>
          Array.from({ length: concurrency }, () =>
            tokens.get(secret, new AbortController().signal),
          ),
        ),
      );
    const expectedTokens = (round: number) =>
      accounts.flatMap((email) => Array.from({ length: concurrency }, () => `${email}-${round}`));
    const first = requestTokens();
    complete.resolve();
    expect(await first).toEqual(expectedTokens(1));
    expect([...exchangeCalls.values()]).toEqual([1, 1]);
    now = initial + 3_539_999;
    expect(await requestTokens()).toEqual(expectedTokens(1));
    expect([...exchangeCalls.values()]).toEqual([1, 1]);

    now = initial + refreshAt;
    complete = Promise.withResolvers<void>();
    const refreshed = requestTokens();
    complete.resolve();
    expect(await refreshed).toEqual(expectedTokens(2));
    expect([...exchangeCalls.values()]).toEqual([2, 2]);
  },
);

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

test.each([
  ["us-east-1", "model/family%3A0/invoke", "first-token"],
  ["eu-west-1", "model/family%2Fvariant/invoke", "second-token"],
  ["us-west-2", "model/family.variant/invoke", undefined],
] as const)(
  "property: Bedrock signing for %s and %s binds each request field but permits query reordering",
  (region, path, sessionToken) => {
    const amzDate = "20261206T110000Z";
    const scope = {
      accessKeyId: "AKIDEXAMPLE",
      region,
      service: "bedrock",
      amzDate,
      signingKey: awsSigningKey("fixture-secret", "20261206", region, "bedrock"),
    };
    const origin = `https://bedrock-runtime.${region}.amazonaws.com`;
    const url = new URL(`${origin}/${path}?tag=b&p=1&tag=a`);
    function signRequest(target: URL, body: string, method: string, token?: string) {
      const headers = new Headers({ "content-type": "application/json" });
      const signedScope = { ...scope, ...(token === undefined ? {} : { sessionToken: token }) };
      signAwsRequest(target, body, headers, signedScope, method);
      expect(headers.get("x-amz-security-token")).toBe(token ?? null);
      const authorization = headers.get("authorization");
      const signature = authorization?.match(/Signature=([0-9a-f]{64})$/)?.[1];
      expect(signature).toBeDefined();
      return { authorization, signature };
    }
    const original = signRequest(url, '{"limit":1}', "POST", sessionToken);
    expect(original.authorization).toContain(
      `Credential=AKIDEXAMPLE/20261206/${region}/bedrock/aws4_request`,
    );
    const reordered = new URL(`${origin}/${path}?tag=a&tag=b&p=1`);
    expect(signRequest(reordered, '{"limit":1}', "POST", sessionToken)).toEqual(original);
    const otherPath = new URL(url);
    otherPath.pathname = "/model/other/invoke";
    const otherQuery = new URL(url);
    otherQuery.searchParams.set("p", "2");
    const signatures = [
      signRequest(otherPath, '{"limit":1}', "POST", sessionToken).signature,
      signRequest(otherQuery, '{"limit":1}', "POST", sessionToken).signature,
      signRequest(url, '{"limit":2}', "POST", sessionToken).signature,
      signRequest(url, '{"limit":1}', "GET", sessionToken).signature,
      signRequest(url, '{"limit":1}', "POST", "changed-token").signature,
    ];
    for (const signature of signatures) expect(signature).not.toBe(original.signature);
  },
);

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
