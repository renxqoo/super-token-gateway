import { GatewayError, channelStateSchema } from "@gateway/contracts";
import type { SQL } from "bun";
import { z } from "zod";

const channelBinding = z.object({
  id: z.uuid(),
  adapter_version_id: z.uuid(),
  config_revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});

const channelBindings = z.array(channelBinding);
const acknowledgedChannelBinding = channelBinding.extend({
  state: channelStateSchema,
  connection_revision: z.number().int().positive(),
  verified_connection_revision: z.number().int().positive().nullable(),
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
      SELECT DISTINCT ON (id) id, adapter_version_id, config_revision
      FROM unnest(
        ${bindings.map((binding) => binding.id)}::uuid[],
        ${bindings.map((binding) => binding.adapter_version_id)}::uuid[],
        ${bindings.map((binding) => binding.config_revision)}::bigint[]
      ) AS projection(id, adapter_version_id, config_revision)
      ORDER BY id, config_revision DESC
    ), locked AS MATERIALIZED (
      SELECT channel.id
      FROM public.channels channel JOIN newest USING (id)
      WHERE channel.provider_binding_revision < newest.config_revision
      ORDER BY channel.id FOR NO KEY UPDATE OF channel
    )
    UPDATE public.channels channel
    SET adapter_version_id = newest.adapter_version_id,
        provider_binding_revision = newest.config_revision,
        state = CASE WHEN channel.state = 'ACTIVE' AND channel.adapter_version_id <> newest.adapter_version_id
          THEN 'PAUSED' ELSE channel.state END,
        verified_connection_revision = CASE WHEN channel.adapter_version_id <> newest.adapter_version_id
          THEN NULL ELSE channel.verified_connection_revision END,
        updated_at = now()
    FROM newest JOIN locked USING (id)
    WHERE channel.id = newest.id AND channel.provider_binding_revision < newest.config_revision
  `;
}
