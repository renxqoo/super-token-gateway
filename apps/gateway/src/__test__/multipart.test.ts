import { inspectRawMultipartParts } from "../../../../tests/fixtures/multipart-wire.ts";
import { expect, test } from "bun:test";
import { getBuiltinProvider } from "@gateway/plugin-engine";
import { createKey } from "@gateway/runtime";
import { parseMultipartFormData } from "../inference/multipart.ts";
import type { ProxyDependencies } from "../inference/types.ts";
import { handleInferenceRequest } from "../proxy.ts";
import { invokeInference } from "./proxy-response-harness.ts";
import {
  makeApiKey,
  makeBillingAccount,
  makeConfig,
  makeFakeDeps,
  makeSnapshot,
} from "./proxy-fixture.ts";

test.each(["transcription", "translation"] as const)(
  "property: duplicate %s multipart scalar fields are rejected before billing and dispatch",
  async (operation) => {
    const run = (field: "prompt" | "input" | "stream", values: readonly string[]) => {
      const form = new FormData();
      form.set("model", "test-chat");
      form.set("file", new File(["fixture audio"], "sample.wav", { type: "audio/wav" }));
      for (const value of values) form.append(field, value);
      return invokeInference(JSON.stringify({ text: "transcribed" }), {
        operation,
        multipartBody: form,
        customerBasis: "INPUT_CHARACTERS",
        supplierBasis: "REQUEST_COMPLETION",
      });
    };
    for (const [field, first, second] of [
      ["prompt", "会议摘要", "备注"],
      ["input", "会议摘要", "备注"],
      ["stream", "false", "true"],
    ] as const) {
      const single = await run(field, [first]);
      expect(single.status, single.wire).toBe(200);
      expect(single.dispatches).toBe(1);
      expect(single.finalized).toEqual(["SETTLED"]);
      if (field === "prompt") expect(single.requestedCustomerAtoms).toBe("4");
      for (const values of [
        [first, second],
        [second, first],
        [first, first],
      ]) {
        const duplicate = await run(field, values);
        expect(duplicate.status, `${field} ${values.join(" / ")}`).toBe(400);
        expect(JSON.parse(duplicate.wire)).toMatchObject({ error: { code: "invalid_request" } });
        expect(duplicate.holds).toBe(0);
        expect(duplicate.dispatches).toBe(0);
      }
    }
  },
);

test("parseMultipartFormData preserves exact MIME, quoted boundary, UTF-8 filename*, binary bytes, and rejects malformed payloads", async () => {
  const binary = new Uint8Array([0x00, 0x0d, 0x0a, 0xff, 0x80, 0x2d, 0x2d]);
  const raw = Buffer.concat([
    Buffer.from(
      'preamble ignored\r\n--b-123\r\nContent-Disposition: form-data; name="field"\r\n\r\nhello\r\n' +
        '--b-123\r\nContent-Disposition: form-data; name="file"; filename="raw"; filename*=UTF-8\'\'%E9%9F%B3%E9%A2%91\r\nContent-Type: audio/wav\r\n\r\n',
    ),
    binary,
    Buffer.from("\r\n--b-123--\r\n"),
  ]);
  const entries = parseMultipartFormData(raw, 'multipart/form-data; boundary="b-123"');
  expect(entries).toHaveLength(2);
  expect(entries[0]).toEqual(["field", "hello"]);
  const file = entries[1]![1];
  expect(file instanceof File).toBe(true);
  if (file instanceof File) {
    expect(file.name).toBe("音频");
    expect(file.type).toBe("audio/wav");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(binary);
  }

  for (const [payload, ct] of [
    [new TextEncoder().encode("plain"), "multipart/form-data"],
    [new TextEncoder().encode("--b\r\n"), "multipart/form-data; boundary=b"],
    [
      new TextEncoder().encode("--b\r\nContent-Type: text/plain\r\n\r\nno-disp\r\n--b--\r\n"),
      "multipart/form-data; boundary=b",
    ],
    [
      new TextEncoder().encode(
        '--b\r\nContent-Disposition: form-data; name="a"\r\n\r\nunterminated',
      ),
      "multipart/form-data; boundary=b",
    ],
  ] as const) {
    expect(() => parseMultipartFormData(payload, ct)).toThrow(
      expect.objectContaining({ status: 400, code: "invalid_request" }),
    );
  }
});

test("symptom: multipart forwarding drops extensionless file Content-Type and rewrites audio/wav to audio/x-wav", async () => {
  const proj = makeBillingAccount("11111111-1111-4111-8111-111111111153", 10);
  const rawKey = createKey();
  const snap = makeSnapshot(1, [proj], [makeApiKey(rawKey, proj.id)]);
  const preset = getBuiltinProvider("openai")!;
  const pluginId = "88888888-8888-4888-8888-888888888853";
  snap.plugins.set(pluginId, {
    id: pluginId,
    name: preset.name,
    version: preset.version,
    capability: "PROVIDER",
    kind: "DECLARATIVE",
    digest: preset.digest,
    wasm_bytes: null,
    webhook_config: null,
    provider_config: preset.provider_config,
    signature: null,
    signing_key_id: null,
    manifest: {},
    enabled: true,
    builtin: true,
  });

  const capturedWireParts: Array<ReturnType<typeof inspectRawMultipartParts>> = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const raw = new Uint8Array(await req.arrayBuffer());
      capturedWireParts.push(inspectRawMultipartParts(raw, req.headers.get("content-type") ?? ""));
      return Response.json({ text: "ok", usage: { type: "duration", seconds: 1 } });
    },
  });

  const acctId = "44444444-4444-4444-8444-444444444453";
  const chId = "33333333-3333-4333-8333-333333333353";
  const custPriceId = "66666666-6666-4666-8666-666666666653";
  const supPriceId = "77777777-7777-4777-8777-777777777753";
  snap.accounts.set(acctId, { id: acctId, name: "acct-mime", state: "ACTIVE", revision: "1" });
  snap.channels.set(chId, {
    id: chId,
    account_id: acctId,
    name: "ch-mime",
    adapter_version_id: pluginId,
    base_url: `http://127.0.0.1:${upstream.port}`,
    secret_ciphertext: "",
    adapter_config: {},
    rpm: 10_000,
    concurrency: 100,
    state: "ACTIVE",
    connection_revision: 1,
    verified_connection_revision: 1,
    routing_policy: {},
    config_revision: 1,
  });
  for (const [id, side] of [
    [custPriceId, "CUSTOMER"],
    [supPriceId, "SUPPLIER"],
  ] as const) {
    snap.prices.set(id, {
      id,
      side,
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: { audio_seconds: { numerator: "10", denominator: "1" } },
      ceilings: { audio_seconds: "60" },
      source_digest: "d-mime",
    });
  }
  snap.models.set("whisper-mime", {
    name: "whisper-mime",
    operations: ["transcription"],
    routing_strategy: "WEIGHTED",
    max_output_tokens: 100,
    enabled: true,
  });
  snap.routesByModel.set("whisper-mime", [
    {
      id: "r-mime",
      model_name: "whisper-mime",
      channel_id: chId,
      upstream_model: "whisper-mime-up",
      operation_allowlist: null,
      operations: ["transcription"],
      billing_price_id: custPriceId,
      cost_version_id: supPriceId,
      priority: 10,
      weight: 100,
      enabled: true,
      retry_policy: { max_attempts: 1 },
      request_policy: {},
      plugin_pipeline: [],
      adapter_overrides: {},
    },
  ]);

  const deps = makeFakeDeps(snap, makeConfig());
  deps.ledger = {
    async acquireHold() {
      return { ok: true, replayed: false, request_id: "req", held_atoms: "1000" };
    },
    async commitTerminal() {
      return {
        ok: true,
        replayed: false,
        charge_id: "chg",
        customer_atoms: "10",
        supplier_cost_atoms: "10",
      };
    },
    async releaseHold() {},
    async markUnknown() {},
  } as unknown as ProxyDependencies["ledger"];

  const payloads = [
    new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0xff, 0x80, 0xfe]),
    Uint8Array.from({ length: 256 }, (_, value) => value),
    Uint8Array.from({ length: 513 }, (_, index) => (index * 31) % 256),
  ];
  const uploadCases = ["recording", "clip.wav", "stream"].flatMap((filename) =>
    ["audio/wav", "audio/wav; rate=16000"].flatMap((mime) =>
      payloads.map((bytes) => ({ filename, mime, bytes })),
    ),
  );

  try {
    for (const item of uploadCases) {
      const form = new FormData();
      form.append("model", "whisper-mime");
      form.append("file", new File([item.bytes], item.filename, { type: item.mime }));
      const resp = await handleInferenceRequest(
        {
          req: {
            raw: new Request("http://127.0.0.1/v1/audio/transcriptions", {
              method: "POST",
              headers: { authorization: `Bearer ${rawKey}` },
              body: form,
            }),
            query: () => undefined,
          },
          json(data, status, extra) {
            return new Response(JSON.stringify(data), {
              status: status ?? 200,
              headers: { "content-type": "application/json", ...extra },
            });
          },
        },
        deps,
        "transcription",
      );
      expect(resp.status).toBe(200);
    }

    expect(capturedWireParts).toHaveLength(uploadCases.length);
    for (let i = 0; i < uploadCases.length; i++) {
      const parts = capturedWireParts[i]!;
      const modelPart = parts.find((p) => p.name === "model");
      expect(new TextDecoder().decode(modelPart?.bytes)).toBe("whisper-mime-up");
      const filePart = parts.find((p) => p.name === "file");
      expect(filePart?.filename).toBe(uploadCases[i]!.filename);
      expect(filePart?.contentType).toBe(uploadCases[i]!.mime);
      expect(filePart?.bytes, `${uploadCases[i]!.filename} ${uploadCases[i]!.mime}`).toEqual(
        uploadCases[i]!.bytes,
      );
    }
  } finally {
    deps.state?.close();
    deps.transport.close();
    await upstream.stop(true);
  }
});
