import { GatewayError } from "@gateway/contracts";
import type { SQL } from "bun";
import { z } from "zod";

const channelBinding = z.object({
  id: z.uuid(),
  provider_plugin_id: z.uuid().nullable(),
  config_revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const channelBindings = z.array(channelBinding);
const acknowledgedChannelBinding = channelBinding.extend({
  source_revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

type ChannelBinding = z.output<typeof channelBinding>;

export function requireChannelBinding(value: unknown, id: string, minimumSourceRevision: number) {
  const binding = acknowledgedChannelBinding.safeParse(value);
  if (
    !binding.success ||
    binding.data.id !== id ||
    binding.data.source_revision < minimumSourceRevision
  )
    throw new GatewayError(502, "gateway_invalid_response", "Invalid Gateway channel revision");
  return binding.data;
}

export function readChannelBindings(value: unknown): ChannelBinding[] {
  const parsed = channelBindings.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export async function applyChannelBindings(db: SQL, bindings: readonly ChannelBinding[]) {
  if (!bindings.length) return;
  await db`
    WITH newest AS MATERIALIZED (
      SELECT DISTINCT ON (id) id, provider_plugin_id, config_revision
      FROM unnest(
        ${bindings.map((binding) => binding.id)}::uuid[],
        ${bindings.map((binding) => binding.provider_plugin_id)}::uuid[],
        ${bindings.map((binding) => binding.config_revision)}::bigint[]
      ) AS projection(id, provider_plugin_id, config_revision)
      ORDER BY id, config_revision DESC
    ), locked AS MATERIALIZED (
      SELECT channel.id
      FROM public.channels channel JOIN newest USING (id)
      WHERE channel.provider_binding_revision < newest.config_revision
      ORDER BY channel.id FOR NO KEY UPDATE OF channel
    )
    UPDATE public.channels channel
    SET provider_plugin_id = newest.provider_plugin_id,
        provider_binding_revision = newest.config_revision,
        updated_at = now()
    FROM newest JOIN locked USING (id)
    WHERE channel.id = newest.id AND channel.provider_binding_revision < newest.config_revision
  `;
}
