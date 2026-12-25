import { expect, spyOn, test } from "bun:test";
import * as nodeCrypto from "node:crypto";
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

test("symptom: VertexTokens.get re-parses RSA private key and credential JSON on cache hit and token refresh", async () => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const secret = JSON.stringify({
    type: "service_account",
    client_email: "hotpath@example.invalid",
    private_key: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  });
  let now = Date.UTC(2026, 5, 1, 0, 0, 0);
  let exchangeCount = 0;
  const tokens = new VertexTokens(
    async () => {
      exchangeCount += 1;
      return Response.json({
        access_token: `tok-${exchangeCount}`,
        token_type: "Bearer",
        expires_in: 3600,
      });
    },
    () => now,
  );

  const createKeySpy = spyOn(nodeCrypto, "createPrivateKey");
  const jsonParseSpy = spyOn(JSON, "parse");
  try {
    const first = await tokens.get(secret, new AbortController().signal);
    expect(first).toBe("tok-1");
    expect(exchangeCount).toBe(1);
    expect(createKeySpy).toHaveBeenCalledTimes(1);
    const parseCountAfterCold = jsonParseSpy.mock.calls.length;

    for (let i = 0; i < 5; i++) {
      now += 1_000;
      const hit = await tokens.get(secret, new AbortController().signal);
      expect(hit).toBe("tok-1");
    }
    expect(exchangeCount).toBe(1);
    expect(createKeySpy).toHaveBeenCalledTimes(1);
    expect(jsonParseSpy.mock.calls.length).toBe(parseCountAfterCold);

    now += 3_540_000;
    const refreshed = await tokens.get(secret, new AbortController().signal);
    expect(refreshed).toBe("tok-2");
    expect(exchangeCount).toBe(2);
    expect(createKeySpy).toHaveBeenCalledTimes(1);
  } finally {
    createKeySpy.mockRestore();
    jsonParseSpy.mockRestore();
  }
});

test("symptom: VertexTokens.get re-parses short-lived access_token JSON on every call or returns expired cached token", async () => {
  const baseMs = Date.UTC(2026, 5, 1, 0, 0, 0);
  let now = baseMs;
  const secret = JSON.stringify({
    access_token: "short-lived-tok",
    expires_at: new Date(baseMs + 60_000).toISOString(),
  });
  const tokens = new VertexTokens(undefined, () => now);
  const jsonParseSpy = spyOn(JSON, "parse");
  try {
    expect(await tokens.get(secret, new AbortController().signal)).toBe("short-lived-tok");
    expect(jsonParseSpy).toHaveBeenCalledTimes(1);

    now = baseMs + 30_000;
    expect(await tokens.get(secret, new AbortController().signal)).toBe("short-lived-tok");
    expect(await tokens.get(secret, new AbortController().signal)).toBe("short-lived-tok");
    expect(jsonParseSpy).toHaveBeenCalledTimes(1);

    now = baseMs + 59_000;
    await expect(tokens.get(secret, new AbortController().signal)).rejects.toMatchObject({
      status: 422,
      code: "invalid_cloud_credentials",
    });
  } finally {
    jsonParseSpy.mockRestore();
  }
});

test("symptom: VertexTokens.get spawns token fetch for pre-aborted signal or triggers unhandled rejection on aborted fetch failure", async () => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const secret = JSON.stringify({
    type: "service_account",
    client_email: "abort-check@example.invalid",
    private_key: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  });
  let fetchCalls = 0;
  let rejectPending!: (err: Error) => void;
  const tokens = new VertexTokens(async () => {
    fetchCalls += 1;
    return new Promise<Response>((_resolve, reject) => {
      rejectPending = reject;
    });
  });

  const preAborted = new AbortController();
  preAborted.abort(new Error("caller already aborted"));
  await expect(tokens.get(secret, preAborted.signal)).rejects.toThrow("caller already aborted");
  expect(fetchCalls).toBe(0);

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const inFlight = new AbortController();
    const pending = tokens.get(secret, inFlight.signal);
    expect(fetchCalls).toBe(1);
    inFlight.abort(new Error("caller aborted mid-flight"));
    await expect(pending).rejects.toThrow("caller aborted mid-flight");
    rejectPending(new Error("upstream token endpoint exploded"));
    await Bun.sleep(20);
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("symptom: VertexTokens.get throws raw SyntaxError instead of 503 cloud_auth_failed on non-JSON token response", async () => {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const secret = JSON.stringify({
    type: "service_account",
    client_email: "bad-json@example.invalid",
    private_key: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  });
  const tokens = new VertexTokens(
    async () =>
      new Response("<html>502 Bad Gateway</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
  );

  await expect(tokens.get(secret, new AbortController().signal)).rejects.toMatchObject({
    status: 503,
    code: "cloud_auth_failed",
    message: "Cloud authentication failed",
  });
});

test("symptom: hmacCredentials keyId and vertexCredentials accessToken accept invalid HTTP header characters", () => {
  expect(() =>
    validateAuthCredentials(
      {
        scheme: "hmac_sha256",
        timestamp_header: "x-ts",
        signature_header: "x-sig",
        key_id_header: "x-key-id",
      },
      JSON.stringify({ secretKey: "super-secret", keyId: "ok-key-1" }),
    ),
  ).not.toThrow();
  expect(() =>
    validateAuthCredentials(
      {
        scheme: "hmac_sha256",
        timestamp_header: "x-ts",
        signature_header: "x-sig",
        key_id_header: "x-key-id",
      },
      JSON.stringify({ secretKey: "super-secret", keyId: "bad-key\r\nX-Injected: yes" }),
    ),
  ).toThrow();
  expect(() =>
    validateAuthCredentials(
      {
        scheme: "hmac_sha256",
        timestamp_header: "x-ts",
        signature_header: "x-sig",
        key_id_header: "x-key-id",
      },
      JSON.stringify({ secretKey: "super-secret", keyId: "bad-key\u010d\u010aInjected: 1" }),
    ),
  ).toThrow();

  const futureIso = new Date(Date.now() + 300_000).toISOString();
  expect(() =>
    validateAuthCredentials(
      { scheme: "gcp_vertex_oauth" },
      JSON.stringify({ access_token: "ya29.valid-token", expires_at: futureIso }),
    ),
  ).not.toThrow();
  expect(() =>
    validateAuthCredentials(
      { scheme: "gcp_vertex_oauth" },
      JSON.stringify({ access_token: "ya29.bad\r\nX-Injected: 1", expires_at: futureIso }),
    ),
  ).toThrow();
  expect(() =>
    validateAuthCredentials(
      { scheme: "gcp_vertex_oauth" },
      JSON.stringify({ access_token: "ya29.bad\u010d\u010aX-Injected: 1", expires_at: futureIso }),
    ),
  ).toThrow();
});

test("symptom: awsCredentials rejects valid multi-digit AWS region suffixes", () => {
  for (const region of ["us-east-1", "us-east-10", "ap-southeast-12", "eu-central-20"]) {
    expect(() =>
      validateAuthCredentials(
        { scheme: "aws_sigv4", service: "bedrock" },
        JSON.stringify({
          accessKeyId: "AKIAIOSFODNN7EXAMPLE",
          secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
          region,
        }),
      ),
    ).not.toThrow();
  }
  for (const badRegion of ["us-east-", "us-east-1a", "1-east-1", "us_east_1"]) {
    expect(() =>
      validateAuthCredentials(
        { scheme: "aws_sigv4", service: "bedrock" },
        JSON.stringify({
          accessKeyId: "AKIAIOSFODNN7EXAMPLE",
          secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
          region: badRegion,
        }),
      ),
    ).toThrow();
  }
});
