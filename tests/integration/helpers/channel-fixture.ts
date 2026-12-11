import type { SQL } from "bun";
import { createCatalogRepository } from "@gateway/ledger";

export async function provisionFixtureChannel<T extends { status: number; data: unknown }>(
  db: SQL,
  send: (body: unknown) => Promise<T>,
  body: Record<string, unknown>,
  activate: boolean,
  apply: (channelId: string, revision: number) => Promise<T>,
) {
  const response = await send(body);
  if (response.status < 200 || response.status >= 300 || !activate) return response;
  const data = response.data as {
    id: string;
    connectionRevision?: number;
    connection_revision?: number;
  };
  const revision = data.connectionRevision ?? data.connection_revision;
  if (!revision) throw new Error("Fixture channel did not return its connection revision");
  const proof = await createCatalogRepository(db).verifyChannelConnection(data.id, revision, true);
  if (!proof) throw new Error("Fixture channel connection changed unexpectedly");
  return apply(data.id, revision);
}

export function upsertFixtureChannel<T extends { status: number; data: unknown }>(
  db: SQL,
  send: (body: unknown) => Promise<T>,
  body: Record<string, unknown>,
) {
  const { enabled, ...input } = body;
  return provisionFixtureChannel(
    db,
    send,
    { ...input, state: enabled === false ? "PAUSED" : "DRAFT" },
    enabled !== false,
    (id, revision) => {
      const { api_key: _key, source_revision, ...saved } = input;
      return send({
        ...saved,
        id,
        state: "ACTIVE",
        expected_connection_revision: revision,
        ...(typeof source_revision === "number" && { source_revision: source_revision + 1 }),
      });
    },
  );
}

export async function activateGatewayFixtureChannel(
  runtime: Pick<
    ReturnType<typeof import("@gateway/gateway").createGatewayRuntime>,
    "catalog" | "snapshot"
  >,
  channelId: string,
  send: (body: Record<string, unknown>) => Promise<{ status: number; data: unknown }>,
) {
  const channel = runtime.snapshot.get().channels.get(channelId);
  if (!channel) throw new Error("Fixture channel is absent from Gateway");
  if (channel.state === "ACTIVE") return;
  await runtime.catalog.verifyChannelConnection(channelId, channel.connection_revision, true);
  const result = await send({
    id: channel.id,
    account_id: channel.account_id,
    name: channel.name,
    base_url: channel.base_url,
    rpm: channel.rpm,
    concurrency: channel.concurrency,
    routing_policy: channel.routing_policy,
    adapter_config: channel.adapter_config,
    state: "ACTIVE",
    expected_connection_revision: channel.connection_revision,
  });
  if (result.status !== 200)
    throw new Error("Fixture channel activation failed: " + JSON.stringify(result.data));
}
