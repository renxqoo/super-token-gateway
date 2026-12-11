import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { afterAll, beforeAll, expect } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

export let h: Awaited<ReturnType<typeof createConsoleTestHarness>>;

export let adminAccess = "";

export let customerAccess = "";

export let billingAccountId = "";

export let accountId = "";

export let channelId = "";

export let customerPriceId = "";

export let supplierPriceId = "";

export async function withBlockedConfigReport<T>(nodeId: string, work: () => Promise<T>) {
  await h.gwDb.begin(async (tx) => {
    await tx`CREATE FUNCTION public.test_keep_node_online() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.last_seen_at = GREATEST(NEW.last_seen_at, OLD.last_seen_at);
        RETURN NEW;
      END
    $$`;
    await tx`CREATE TRIGGER test_keep_node_online
      BEFORE UPDATE OF last_seen_at ON public.gateway_config_nodes
      FOR EACH ROW EXECUTE FUNCTION public.test_keep_node_online()`;
    await tx`UPDATE public.gateway_config_nodes
      SET last_seen_at = clock_timestamp() + interval '1 minute' WHERE id = ${nodeId}`;
  });
  try {
    return await h.gwDb.begin(async (tx) => {
      const nodes =
        await tx`SELECT id FROM public.gateway_config_nodes WHERE id = ${nodeId} FOR UPDATE`;
      expect(nodes).toEqual([{ id: nodeId }]);
      return work();
    });
  } finally {
    await h.gwDb.begin(async (tx) => {
      await tx`DROP TRIGGER test_keep_node_online ON public.gateway_config_nodes`;
      await tx`DROP FUNCTION public.test_keep_node_online()`;
      await tx`UPDATE public.gateway_config_nodes
        SET last_seen_at = LEAST(last_seen_at, clock_timestamp()) WHERE id = ${nodeId}`;
    });
  }
}

export function registerSyncFixture() {
  beforeAll(async () => {
    h = await createConsoleTestHarness({ enableWorker: false });
    const boot = await h.bootstrapAdmin();
    adminAccess = boot.accessToken;
    const user = await h.registerUser("sync-owner@example.com");
    customerAccess = user.accessToken;
    billingAccountId = user.defaultBillingAccountId;

    const topup = await h.adminApi(
      "POST",
      `/admin/v1/finance/billing-accounts/${billingAccountId}/topups`,
      adminAccess,
      {
        external_ref: "sync-topup-1",
        amount_atoms: "500000",
      },
    );
    expect(topup.status).toBe(200);

    const acc = await h.adminApi<{ id: string }>(
      "POST",
      "/admin/v1/upstream-accounts",
      adminAccess,
      {
        name: "sync-acc",
      },
    );
    expect(acc.status).toBe(201);
    accountId = acc.data.id;
    await h.adminApi("POST", `/admin/v1/upstream-accounts/${accountId}/recharges`, adminAccess, {
      currency: "USD",
      external_ref: "sync-sup-1",
      amount_atoms: "500000",
    });

    const ch = await h.createActiveChannel<{ id: string }>(adminAccess, {
      account_id: accountId,
      name: "sync-ch",
      adapter_version_id: builtinAdapterVersionId("openai"),
      base_url: h.mockUrl,
      api_key: "sk-sync-initial",
    });
    expect(ch.status).toBe(201);
    channelId = ch.data.id;

    const cp = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
      "POST",
      "/admin/v1/pricing-templates",
      adminAccess,
      {
        name: "sync-cust-price",
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "10", denominator: "1" },
          output_tokens: { numerator: "20", denominator: "1" },
        },
        ceilings: { input_tokens: "10000", output_tokens: "1000" },
      },
    );
    expect(cp.status).toBe(201);
    customerPriceId = cp.data.currentPriceVersionId;

    const sp = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
      "POST",
      "/admin/v1/pricing-templates",
      adminAccess,
      {
        name: "sync-sup-price",
        side: "SUPPLIER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "1", denominator: "1" },
          output_tokens: { numerator: "2", denominator: "1" },
        },
        ceilings: { input_tokens: "10000", output_tokens: "1000" },
      },
    );
    expect(sp.status).toBe(201);
    supplierPriceId = sp.data.currentPriceVersionId;

    const model = await h.adminApi("POST", "/admin/v1/models", adminAccess, {
      name: "sync-gpt",
      display_name: "Sync GPT",
      operations: ["chat"],
      max_output_tokens: 100,
      market_price_version_id: cp.data.currentPriceVersionId,
    });
    expect(model.status).toBe(201);
  });

  afterAll(async () => {
    await h?.close();
  });
}
