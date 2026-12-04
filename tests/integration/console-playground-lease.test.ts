import { expect, test } from "bun:test";
import { createConsoleRuntime } from "@gateway/console-api";
import { callJson, createConsoleTestHarness } from "./helpers/console-harness.ts";

const playgroundRequest = {
  protocol: "chat",
  model: "missing-model",
  body: { messages: [{ role: "user", content: "Hello" }] },
};

async function developerWithOneKeySlot(h: Awaited<ReturnType<typeof createConsoleTestHarness>>) {
  const owner = await h.registerUser("playground-lease-owner@example.test");
  const developer = await h.registerUser("playground-lease-developer@example.test");
  const org = await h.seedLegacyOrganization(owner.accessToken, {
    name: "Playground lease",
    slug: "playground-lease",
  });
  const account = org.data.default_billing_account_id;
  await h.conDb`INSERT INTO public.org_members (org_id, user_id, role)
    VALUES (${org.data.id}, ${developer.user.id}, 'DEVELOPER')`;
  await h.conDb`UPDATE public.billing_accounts
    SET developer_max_active_keys = 1, developer_key_spend_limit_atoms = '123'
    WHERE id = ${account}`;
  return {
    customerRoot: `/api/v1/billing-accounts/${account}`,
    accessToken: developer.accessToken,
  };
}

async function onReplica<T>(
  h: Awaited<ReturnType<typeof createConsoleTestHarness>>,
  run: (origin: string) => Promise<T>,
  security = h.consoleConfig.gatewayTokens.security!,
): Promise<T> {
  const config = {
    ...h.consoleConfig,
    gatewayTokens: { ...h.consoleConfig.gatewayTokens, security },
  };
  const replica = createConsoleRuntime({ config });
  try {
    await replica.start();
    using server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, server) => replica.fetchClient(request, server.requestIP(request)?.address),
    });
    return await run(server.url.origin);
  } finally {
    await replica.close();
  }
}

test("symptom: a Playground key consumes the only developer key slot on another Console replica", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const { customerRoot, accessToken } = await developerWithOneKeySlot(h);
    const path = `${customerRoot}/playground/invoke`;
    const admitted = { status: 404, data: { error: { code: "model_not_found" } } };
    expect(await h.clientApi("POST", path, accessToken, playgroundRequest)).toMatchObject(admitted);
    await onReplica(h, async (origin) => {
      expect(await callJson(origin, "POST", path, accessToken, playgroundRequest)).toMatchObject(
        admitted,
      );
      const list = await callJson<{ items: { id: string; spendLimitAtoms: string }[] }>(
        origin,
        "GET",
        `${customerRoot}/api-keys`,
        accessToken,
      );
      expect(list.status).toBe(200);
      expect(list.data.items).toHaveLength(1);
      expect(list.data.items[0]?.spendLimitAtoms).toBe("123");
      expect(list.data.items[0]).not.toHaveProperty("key");
      expect(list.data.items[0]).not.toHaveProperty("playgroundKeyDigest");
      const ordinary = await callJson(origin, "POST", `${customerRoot}/api-keys`, accessToken, {
        name: "Ordinary key",
      });
      expect(ordinary).toMatchObject({
        status: 403,
        data: { error: { code: "key_limit_exceeded" } },
      });
    });
  } finally {
    await h.close();
  }
});

test("symptom: a lost successful Gateway sync reply creates a replacement Playground key on retry", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const { customerRoot, accessToken } = await developerWithOneKeySlot(h);
    const path = `${customerRoot}/playground/invoke`;
    let intercepted = false;
    h.setGatewayInterceptor(async (url, init, forward) => {
      const response = await forward();
      if (
        !intercepted &&
        init?.method === "PUT" &&
        new URL(url).pathname === "/internal/v1/api-keys"
      ) {
        expect(response.status).toBe(200);
        await response.body?.cancel();
        intercepted = true;
        return Response.json(
          { error: { code: "gateway_unavailable", message: "Fixture" } },
          { status: 503 },
        );
      }
      return response;
    });
    const interrupted = await h.clientApi("POST", path, accessToken, playgroundRequest);
    expect(intercepted).toBe(true);
    expect(interrupted.status).toBe(503);
    h.setGatewayInterceptor(null);
    expect(await h.clientApi("POST", path, accessToken, playgroundRequest)).toMatchObject({
      status: 404,
      data: { error: { code: "model_not_found" } },
    });
    const list = await h.clientApi<{ items: { revokedAt: string | null }[] }>(
      "GET",
      `${customerRoot}/api-keys`,
      accessToken,
    );
    expect(list.status).toBe(200);
    expect(list.data.items).toHaveLength(1);
    expect(list.data.items[0]?.revokedAt).toBeNull();
  } finally {
    await h.close();
  }
});

test("a replica with a different security credential refuses to reuse an existing Playground key", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const { customerRoot, accessToken } = await developerWithOneKeySlot(h);
    const path = `${customerRoot}/playground/invoke`;
    const admitted = { status: 404, data: { error: { code: "model_not_found" } } };
    expect(await h.clientApi("POST", path, accessToken, playgroundRequest)).toMatchObject(admitted);
    await onReplica(
      h,
      async (origin) => {
        expect(await callJson(origin, "POST", path, accessToken, playgroundRequest)).toMatchObject({
          status: 403,
          data: { error: { code: "forbidden" } },
        });
      },
      "isolated-replica-security-credential",
    );
    expect(await h.clientApi("POST", path, accessToken, playgroundRequest)).toMatchObject(admitted);
  } finally {
    await h.close();
  }
});

test("Playground keys retain their managed expiration", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const { customerRoot, accessToken } = await developerWithOneKeySlot(h);
    expect(
      (
        await h.clientApi(
          "POST",
          `${customerRoot}/playground/invoke`,
          accessToken,
          playgroundRequest,
        )
      ).status,
    ).toBe(404);
    const list = await h.clientApi<{ items: { id: string; expiresAt: string }[] }>(
      "GET",
      `${customerRoot}/api-keys`,
      accessToken,
    );
    expect(list.data.items).toHaveLength(1);
    const [key] = list.data.items;
    expect(key?.expiresAt).not.toBeNull();
    const path = `${customerRoot}/api-keys/${key!.id}`;
    expect(await h.clientApi("PATCH", path, accessToken, { expires_at: null })).toMatchObject({
      status: 409,
      data: { error: { code: "key_expiry_managed" } },
    });
    expect(await h.clientApi("PATCH", path, accessToken, { name: "Renamed" })).toMatchObject({
      status: 200,
      data: { expiresAt: key!.expiresAt },
    });
  } finally {
    await h.close();
  }
});
