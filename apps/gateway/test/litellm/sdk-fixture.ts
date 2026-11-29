import { expect } from "bun:test";
import { fileURLToPath } from "node:url";
import type { createGatewayRuntime } from "../../src/index.ts";

type Exchange = {
  path: string;
  status: number;
  requestId: string | null;
  droppedFields: string | null;
  errorCode: string | undefined;
  errorBody: string | undefined;
};

export async function runSdk(
  runtime: ReturnType<typeof createGatewayRuntime>,
  key: string,
  journey: "smoke" | "agent" | "errors" | "boundaries",
  cases: unknown[],
) {
  const exchanges: Exchange[] = [];
  const listener = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const response = await runtime.fetchPublic(request, {
        getPeerAddress: () => server.requestIP(request)?.address,
      });
      const errorBody =
        !response.ok && response.headers.get("content-type")?.includes("application/json")
          ? await response.clone().text()
          : undefined;
      const error = errorBody
        ? (JSON.parse(errorBody) as { error?: { code?: string } })
        : undefined;
      exchanges.push({
        errorBody,
        errorCode: error?.error?.code,
        path: new URL(request.url).pathname,
        status: response.status,
        requestId: response.headers.get("x-request-id"),
        droppedFields: response.headers.get("x-gateway-dropped-fields"),
      });
      return response;
    },
  });
  try {
    const client = Bun.spawn(
      [
        process.env.LITELLM_PYTHON ?? "python3",
        fileURLToPath(new URL("./sdk_client.py", import.meta.url)),
      ],
      {
        env: {
          PATH: process.env.PATH ?? "",
          LITELLM_LOCAL_MODEL_COST_MAP: "True",
          NO_PROXY: "127.0.0.1",
          PYTHONDONTWRITEBYTECODE: "1",
        },
        stdin: new Blob([
          JSON.stringify({ key, journey, cases, base_url: `http://127.0.0.1:${listener.port}/v1` }),
        ]),
        signal: AbortSignal.timeout(25_000),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [code, stdout, stderr] = await Promise.all([
      client.exited,
      new Response(client.stdout).text(),
      new Response(client.stderr).text(),
    ]);
    expect(code, stderr).toBe(0);
    return { report: JSON.parse(stdout.trim().split("\n").at(-1)!) as unknown, exchanges };
  } finally {
    await listener.stop(true);
  }
}

export async function verifySettlements(
  runtime: ReturnType<typeof createGatewayRuntime>,
  exchanges: Exchange[],
  expectedRequests: number,
) {
  expect(exchanges).toHaveLength(expectedRequests);
  expect(new Set(exchanges.map(({ requestId }) => requestId)).size).toBe(expectedRequests);
  for (const { path, status, requestId } of exchanges) {
    expect(status, path).toBe(200);
    expect(requestId, path).toBeTruthy();
    const billing = await runtime.queries.getRequestBilling(requestId!);
    expect(billing.hold?.state, path).toBe("SETTLED");
    expect(billing.charge?.usage, path).toMatchObject({ output_tokens: "5" });
  }
  expect(await runtime.ledger.auditConservation()).toMatchObject({
    ok: true,
    open_holds: 0,
    unknown_holds: 0,
  });
}
