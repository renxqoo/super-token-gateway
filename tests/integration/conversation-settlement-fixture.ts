import { createGatewayRuntime } from "@gateway/gateway";
import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { db, fakeUpstream, makeConfig, setup } from "./smart-routing-fixture.ts";

export async function createConversationFixture(
  options: Pick<
    NonNullable<Parameters<typeof setup>[2]>,
    "retryOnAmbiguous" | "adapterOverrides" | "channelConfig"
  > & {
    fallback?: ReturnType<typeof fakeUpstream>;
  } = {},
) {
  const { fallback, ...routing } = options;
  const runtime = createGatewayRuntime({
    config: makeConfig(),
    db,
    wasmExecutor: null,
  });
  const upstream = fakeUpstream("missing-partition");
  async function close() {
    await runtime.close();
    await upstream.server.stop(true);
  }
  try {
    await runtime.start();
    const adapterVersionId = builtinAdapterVersionId("deepseek");
    const f = await setup(runtime, fallback ? [upstream, fallback] : [upstream], {
      adapterVersionId,
      cachedInputPrice: true,
      ...(fallback && { priority: [1, 0], maxAttempts: 2 }),
      ...routing,
    });
    const channelId = String(f.channels[0]!.id);
    const supplierId = String(f.channels[0]!.account_id);
    const read = (id: string) => runtime.queries.getRequestBilling(id);
    async function delivered(id: string) {
      const until = performance.now() + 4000;
      while (performance.now() < until) {
        const h = (await read(id)).hold;
        if (h?.deliveryWrite && h.deliveryWrite.write_result !== "pending") return h;
      }
      throw new Error("Delivery confirmation did not commit");
    }
    return {
      runtime,
      upstream,
      f,
      close,
      read,
      delivered,
      supplierId,
      channelId,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
