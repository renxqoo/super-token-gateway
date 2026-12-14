import { GatewayError, channelStateSchema } from "@gateway/contracts";
import type { SQL } from "bun";
import { z } from "zod";

const channelBinding = z.object({
  id: z.uuid(),
  adapter_version_id: z.uuid(),
  config_revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  preserve_verification: z.boolean().optional(),
});

const channelBindings = z.array(channelBinding);
const acknowledgedChannelBinding = channelBinding
  .extend({
    state: channelStateSchema,
    connection_revision: z.number().int().positive(),
    verified_connection_revision: z.number().int().positive().nullable(),
    source_revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  })
  .refine(({ state, connection_revision, verified_connection_revision }) =>
    verified_connection_revision === null
      ? state !== "ACTIVE"
      : verified_connection_revision === connection_revision,
  );

const channelBindingSnapshots = z.array(acknowledgedChannelBinding);

type ChannelBinding = z.output<typeof channelBinding>;
type ChannelBindingSnapshot = z.output<typeof acknowledgedChannelBinding>;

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

export function readChannelBindingSnapshots(value: unknown): ChannelBindingSnapshot[] {
  const parsed = channelBindingSnapshots.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export async function applyChannelBindingSnapshots(
  db: SQL,
  snapshots: readonly ChannelBindingSnapshot[],
) {
  if (!snapshots.length) return;
  await db`
    WITH incoming AS MATERIALIZED (
      SELECT DISTINCT ON (id)
        id, adapter_version_id, config_revision, state,
        connection_revision, verified_connection_revision, source_revision
      FROM unnest(
        ${snapshots.map((item) => item.id)}::uuid[],
        ${snapshots.map((item) => item.adapter_version_id)}::uuid[],
        ${snapshots.map((item) => item.config_revision)}::bigint[],
        ${snapshots.map((item) => item.state)}::text[],
        ${snapshots.map((item) => item.connection_revision)}::bigint[],
        ${snapshots.map((item) => item.verified_connection_revision)}::bigint[],
        ${snapshots.map((item) => item.source_revision)}::bigint[]
      ) AS projection(
        id, adapter_version_id, config_revision, state,
        connection_revision, verified_connection_revision, source_revision
      )
      ORDER BY id, config_revision DESC
    ), locked AS MATERIALIZED (
      SELECT channel.id,
        channel.sync_status = 'SYNCED'
          AND channel.synced_revision = channel.desired_revision
          AND channel.desired_revision <= incoming.source_revision
          AND incoming.connection_revision >= channel.connection_revision AS authoritative,
        incoming.connection_revision > channel.connection_revision
          OR (incoming.adapter_version_id <> channel.adapter_version_id
              AND incoming.verified_connection_revision IS NULL) AS invalidate
      FROM public.channels channel JOIN incoming USING (id)
      WHERE channel.provider_binding_revision < incoming.config_revision
      ORDER BY channel.id FOR NO KEY UPDATE OF channel
    )
    UPDATE public.channels channel
    SET adapter_version_id = incoming.adapter_version_id,
        provider_binding_revision = incoming.config_revision,
        connection_revision = GREATEST(channel.connection_revision, incoming.connection_revision),
        state = CASE
          WHEN locked.authoritative THEN incoming.state
          WHEN locked.invalidate AND channel.state = 'ACTIVE' THEN 'PAUSED'
          ELSE channel.state
        END,
        verified_connection_revision = CASE
          WHEN locked.authoritative THEN incoming.verified_connection_revision
          WHEN locked.invalidate THEN NULL
          ELSE channel.verified_connection_revision
        END,
        updated_at = now()
    FROM incoming JOIN locked USING (id)
    WHERE channel.id = incoming.id AND channel.provider_binding_revision < incoming.config_revision
  `;
}

export async function applyChannelBindings(db: SQL, bindings: readonly ChannelBinding[]) {
  if (!bindings.length) return;
  await db`
    WITH incoming AS MATERIALIZED (
      SELECT id, adapter_version_id, config_revision, preserve_verification
      FROM unnest(
        ${bindings.map((binding) => binding.id)}::uuid[],
        ${bindings.map((binding) => binding.adapter_version_id)}::uuid[],
        ${bindings.map((binding) => binding.config_revision)}::bigint[],
        ${bindings.map((binding) => binding.preserve_verification === true)}::boolean[]
      ) AS projection(id, adapter_version_id, config_revision, preserve_verification)
    ), deduped AS MATERIALIZED (
      SELECT DISTINCT ON (id, config_revision)
        id, adapter_version_id, config_revision, preserve_verification
      FROM incoming
      ORDER BY id, config_revision, preserve_verification ASC
    ), latest AS MATERIALIZED (
      SELECT DISTINCT ON (id) id, adapter_version_id, config_revision
      FROM deduped
      ORDER BY id, config_revision DESC
    ), locked AS MATERIALIZED (
      SELECT channel.id, channel.adapter_version_id, channel.provider_binding_revision
      FROM public.channels channel JOIN latest USING (id)
      WHERE channel.provider_binding_revision < latest.config_revision
      ORDER BY channel.id FOR NO KEY UPDATE OF channel
    ), transitions AS (
      SELECT deduped.id,
        deduped.adapter_version_id,
        deduped.preserve_verification,
        LAG(deduped.adapter_version_id, 1, locked.adapter_version_id) OVER (
          PARTITION BY deduped.id ORDER BY deduped.config_revision
        ) AS previous_adapter_version_id
      FROM deduped JOIN locked USING (id)
      WHERE deduped.config_revision > locked.provider_binding_revision
    ), invalidated AS MATERIALIZED (
      SELECT id,
        bool_or(NOT preserve_verification AND adapter_version_id <> previous_adapter_version_id) AS invalidate
      FROM transitions
      GROUP BY id
    )
    UPDATE public.channels channel
    SET adapter_version_id = latest.adapter_version_id,
        provider_binding_revision = latest.config_revision,
        state = CASE WHEN invalidated.invalidate AND channel.state = 'ACTIVE'
          THEN 'PAUSED' ELSE channel.state END,
        verified_connection_revision = CASE WHEN invalidated.invalidate
          THEN NULL ELSE channel.verified_connection_revision END,
        updated_at = now()
    FROM latest JOIN locked USING (id) JOIN invalidated USING (id)
    WHERE channel.id = latest.id AND channel.provider_binding_revision < latest.config_revision
  `;
}
