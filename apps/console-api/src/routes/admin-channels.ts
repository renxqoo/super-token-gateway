import {
  createChannelInputSchema,
  createChannelKeyInputSchema,
  GatewayError,
  updateChannelInputSchema,
  updateChannelKeyInputSchema,
  type ChannelKeyView,
  type ChannelView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { hasProviderPreset, listProviderPresets } from "@gateway/providers";
import { encryptWithKeyring } from "@gateway/runtime";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  getClientIp,
  parseJsonBody,
  parseJsonField,
  requireUuid,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware, maskSecret } from "../security.ts";

type RawChannelRow = Omit<ChannelView, "routing_policy" | "upstream_balance_snapshot"> & {
  routing_policy: ChannelView["routing_policy"] | string;
  upstream_balance_snapshot: ChannelView["upstream_balance_snapshot"] | string | null;
};

const CHANNEL_COLUMNS = `
  id,
  name,
  provider_preset,
  base_url,
  routing_policy,
  cost_multiplier_bps,
  soft_budget_usd_atoms::text,
  soft_budget_currency,
  soft_budget_window,
  upstream_balance_snapshot,
  priority,
  weight,
  enabled,
  auto_disabled_reason,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

const CHANNEL_KEY_COLUMNS = `
  id,
  channel_id,
  label,
  secret_hint,
  weight,
  enabled,
  to_char(cooldown_until AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS cooldown_until,
  consecutive_failures,
  last_error_code,
  to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;

function mapChannel(row: RawChannelRow): ChannelView {
  return {
    ...row,
    routing_policy: parseJsonField(row.routing_policy, {}),
    upstream_balance_snapshot:
      row.upstream_balance_snapshot === null || row.upstream_balance_snapshot === undefined
        ? null
        : parseJsonField(row.upstream_balance_snapshot, null),
  };
}

export function registerAdminChannelRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/providers/presets", requireAdmin, (c) => {
    const items = listProviderPresets();
    return c.json({ items, total: items.length });
  });

  app.get("/admin/v1/channels", requireAdmin, async (c) => {
    const rows = await deps.db.unsafe<RawChannelRow[]>(
      `SELECT ${CHANNEL_COLUMNS} FROM public.channels ORDER BY priority DESC, created_at ASC`,
    );
    return c.json({ items: rows.map(mapChannel) });
  });

  app.post("/admin/v1/channels", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createChannelInputSchema);
    if (!hasProviderPreset(input.provider_preset)) {
      throw new GatewayError(
        400,
        "invalid_provider_preset",
        `Unknown preset: ${input.provider_preset}`,
      );
    }
    const id = fastUuidV7();
    const ip = getClientIp(c);
    const channel = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<RawChannelRow[]>(
        `INSERT INTO public.channels (
           id, name, provider_preset, base_url, routing_policy, cost_multiplier_bps,
           soft_budget_usd_atoms, soft_budget_currency, soft_budget_window, priority, weight, enabled
         )
         VALUES (
           $1::uuid, $2, $3, $4, $5::jsonb, $6,
           $7::bigint, $8, $9, $10, $11, $12
         )
         RETURNING ${CHANNEL_COLUMNS}`,
        [
          id,
          input.name,
          input.provider_preset,
          input.base_url,
          input.routing_policy ?? {},
          input.cost_multiplier_bps,
          input.soft_budget_usd_atoms ?? null,
          input.soft_budget_currency,
          input.soft_budget_window ?? null,
          input.priority,
          input.weight,
          input.enabled,
        ],
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel.create",
        targetType: "channel",
        targetId: id,
        payload: { name: input.name, provider_preset: input.provider_preset },
        ip,
      });
      return mapChannel(row!);
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ channel }, 201);
  });

  app.patch("/admin/v1/channels/:channelId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const input = await parseJsonBody(c, updateChannelInputSchema);
    if (input.provider_preset && !hasProviderPreset(input.provider_preset)) {
      throw new GatewayError(
        400,
        "invalid_provider_preset",
        `Unknown preset: ${input.provider_preset}`,
      );
    }

    const update = createSqlUpdateBuilder();
    if (input.name !== undefined) update.set("name", input.name);
    if (input.provider_preset !== undefined) update.set("provider_preset", input.provider_preset);
    if (input.base_url !== undefined) update.set("base_url", input.base_url);
    if (input.routing_policy !== undefined) {
      update.set("routing_policy", input.routing_policy, "::jsonb");
    }
    if (input.cost_multiplier_bps !== undefined) {
      update.set("cost_multiplier_bps", input.cost_multiplier_bps);
    }
    if (input.soft_budget_usd_atoms !== undefined) {
      update.set("soft_budget_usd_atoms", input.soft_budget_usd_atoms, "::bigint");
    }
    if (input.soft_budget_currency !== undefined) {
      update.set("soft_budget_currency", input.soft_budget_currency);
    }
    if (input.soft_budget_window !== undefined) {
      update.set("soft_budget_window", input.soft_budget_window);
    }
    if (input.priority !== undefined) update.set("priority", input.priority);
    if (input.weight !== undefined) update.set("weight", input.weight);
    if (input.enabled !== undefined) update.set("enabled", input.enabled);
    if (input.auto_disabled_reason !== undefined) {
      update.set("auto_disabled_reason", input.auto_disabled_reason);
    }
    if (update.isEmpty()) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }

    const channelIdParam = update.addParam(channelId);
    const ip = getClientIp(c);
    const channel = await deps.db.begin("isolation level read committed", async (tx) => {
      const [existing] = await tx<
        {
          id: string;
          soft_budget_usd_atoms: string | null;
          soft_budget_window: ChannelView["soft_budget_window"];
        }[]
      >`
        SELECT id, soft_budget_usd_atoms::text, soft_budget_window
        FROM public.channels
        WHERE id = ${channelId}::uuid
        FOR UPDATE
      `;
      if (!existing) throw new GatewayError(404, "channel_not_found", "Channel not found");

      const nextSoftBudgetAtoms =
        input.soft_budget_usd_atoms !== undefined
          ? input.soft_budget_usd_atoms
          : existing.soft_budget_usd_atoms;
      const nextSoftBudgetWindow =
        input.soft_budget_window !== undefined
          ? input.soft_budget_window
          : existing.soft_budget_window;
      if (
        nextSoftBudgetAtoms !== null &&
        nextSoftBudgetWindow !== "DAILY" &&
        nextSoftBudgetWindow !== "MONTHLY"
      ) {
        throw new GatewayError(
          400,
          "validation_error",
          "soft_budget_window is required when soft_budget_usd_atoms is set",
        );
      }

      const [row] = await tx.unsafe<RawChannelRow[]>(
        `UPDATE public.channels SET ${update.toSetClause()} WHERE id = ${channelIdParam}::uuid RETURNING ${CHANNEL_COLUMNS}`,
        update.params,
      );
      if (!row) throw new GatewayError(404, "channel_not_found", "Channel not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel.update",
        targetType: "channel",
        targetId: channelId,
        payload: { updated_fields: Object.keys(input) },
        ip,
      });
      return mapChannel(row);
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ channel });
  });

  app.delete("/admin/v1/channels/:channelId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const ip = getClientIp(c);
    await deps.db.begin("isolation level read committed", async (tx) => {
      const [deleted] = await tx<{ id: string; name: string }[]>`
        DELETE FROM public.channels WHERE id = ${channelId}::uuid RETURNING id, name
      `;
      if (!deleted) throw new GatewayError(404, "channel_not_found", "Channel not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel.delete",
        targetType: "channel",
        targetId: channelId,
        payload: { name: deleted.name },
        ip,
      });
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ deleted: true });
  });

  app.get("/admin/v1/channels/:channelId/keys", requireAdmin, async (c) => {
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const rows = await deps.db.unsafe<ChannelKeyView[]>(
      `SELECT ${CHANNEL_KEY_COLUMNS}
       FROM public.channel_keys
       WHERE channel_id = $1::uuid
       ORDER BY weight DESC, created_at ASC`,
      [channelId],
    );
    return c.json({ items: rows });
  });

  app.post("/admin/v1/channels/:channelId/keys", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const input = await parseJsonBody(c, createChannelKeyInputSchema);
    const keyId = fastUuidV7();
    const encryptedSecret = encryptWithKeyring(
      input.secret,
      deps.config.encryptionKeyring,
      `channel_key:${channelId}:${keyId}`,
    );
    const secretHint = maskSecret(input.secret);
    const ip = getClientIp(c);

    const key = await deps.db.begin("isolation level read committed", async (tx) => {
      const [ch] = await tx<{ id: string }[]>`
        SELECT id FROM public.channels WHERE id = ${channelId}::uuid
      `;
      if (!ch) throw new GatewayError(404, "channel_not_found", "Channel not found");
      const [row] = await tx.unsafe<ChannelKeyView[]>(
        `INSERT INTO public.channel_keys (
           id, channel_id, label, encrypted_secret, secret_hint, weight, enabled
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7)
         RETURNING ${CHANNEL_KEY_COLUMNS}`,
        [keyId, channelId, input.label, encryptedSecret, secretHint, input.weight, input.enabled],
      );
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel_key.create",
        targetType: "channel_key",
        targetId: keyId,
        payload: { channel_id: channelId, label: input.label, secret_hint: secretHint },
        ip,
      });
      return row!;
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ channel_key: key }, 201);
  });

  app.patch("/admin/v1/channels/:channelId/keys/:keyId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const keyId = requireUuid(c.req.param("keyId"), "keyId");
    const input = await parseJsonBody(c, updateChannelKeyInputSchema);

    const update = createSqlUpdateBuilder();
    if (input.label !== undefined) update.set("label", input.label);
    if (input.secret !== undefined) {
      update
        .set(
          "encrypted_secret",
          encryptWithKeyring(
            input.secret,
            deps.config.encryptionKeyring,
            `channel_key:${channelId}:${keyId}`,
          ),
        )
        .set("secret_hint", maskSecret(input.secret));
    }
    if (input.weight !== undefined) update.set("weight", input.weight);
    if (input.enabled !== undefined) update.set("enabled", input.enabled);
    if (input.clear_cooldown === true) {
      update
        .setRaw("cooldown_until = NULL")
        .setRaw("consecutive_failures = 0")
        .setRaw("last_error_code = NULL");
    }
    if (update.isEmpty()) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }

    const keyIdParam = update.addParam(keyId);
    const channelIdParam = update.addParam(channelId);
    const ip = getClientIp(c);
    const key = await deps.db.begin("isolation level read committed", async (tx) => {
      const [row] = await tx.unsafe<ChannelKeyView[]>(
        `UPDATE public.channel_keys
         SET ${update.toSetClause()}
         WHERE id = ${keyIdParam}::uuid AND channel_id = ${channelIdParam}::uuid
         RETURNING ${CHANNEL_KEY_COLUMNS}`,
        update.params,
      );
      if (!row) throw new GatewayError(404, "channel_key_not_found", "Channel key not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel_key.update",
        targetType: "channel_key",
        targetId: keyId,
        payload: {
          channel_id: channelId,
          rotated_secret: input.secret !== undefined,
          cleared_cooldown: input.clear_cooldown === true,
        },
        ip,
      });
      return row;
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ channel_key: key });
  });

  app.delete("/admin/v1/channels/:channelId/keys/:keyId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const channelId = requireUuid(c.req.param("channelId"), "channelId");
    const keyId = requireUuid(c.req.param("keyId"), "keyId");
    const ip = getClientIp(c);
    await deps.db.begin("isolation level read committed", async (tx) => {
      const [deleted] = await tx<{ id: string; label: string }[]>`
        DELETE FROM public.channel_keys
        WHERE id = ${keyId}::uuid AND channel_id = ${channelId}::uuid
        RETURNING id, label
      `;
      if (!deleted) throw new GatewayError(404, "channel_key_not_found", "Channel key not found");
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "channel_key.delete",
        targetType: "channel_key",
        targetId: keyId,
        payload: { channel_id: channelId, label: deleted.label },
        ip,
      });
    });
    await deps.invalidator.bumpConfigEpoch();
    return c.json({ deleted: true });
  });
}
