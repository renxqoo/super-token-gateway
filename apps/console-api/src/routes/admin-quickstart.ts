import { timingSafeEqual } from "node:crypto";
import { grantCreditInTx, type HydratedOrgBalance } from "@gateway/billing";
import {
  atomsSchema,
  GatewayError,
  normalizedEmailSchema,
  quickstartBootstrapInputSchema,
  type AuthUserView,
  type ChannelKeyView,
  type ModelRouteView,
  type ModelView,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { getProviderPresetReadonly } from "@gateway/providers";
import { encryptWithKeyring } from "@gateway/runtime";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  getClientIp,
  parseJsonBody,
  RateLimitExceededError,
  TS_ISO_FMT,
  writeAuditLog,
} from "../http.ts";
import {
  CHANNEL_COLUMNS,
  CHANNEL_KEY_COLUMNS,
  DEFAULT_MODEL_CAPABILITIES,
  mapChannel,
  mapModel,
  mapRoute,
  MODEL_COLUMNS,
  ROUTE_COLUMNS,
  type RawChannelRow,
  type RawModelRow,
  type RawRouteRow,
} from "../lib/catalog-queries.ts";
import {
  allocateNextPriceVersionInTx,
  assertCustomerMarginInTx,
  insertPriceVersionInTx,
  resolveEffectiveFromInTx,
  validateAndPrepareRateCard,
} from "../lib/pricing-versions.ts";
import {
  assertSettlementCurrencyEnabled,
  createOrgWithWalletInTx,
  defaultPersonalOrgName,
  readDefaultSettlementCurrency,
} from "../org-provisioning.ts";
import {
  convertLegacyRatesToPriceVersionPayload,
  loadCurrencyDecimalsMap,
} from "../pricing-compiler.ts";
import {
  appendSetCookie,
  createSessionRecord,
  generateApiKey,
  hashApiKey,
  hashPassword,
  maskSecret,
  resolveSessionFromRequest,
} from "../security.ts";

const QUICKSTART_BOOTSTRAP_LOCK_KEY = 88421020;

const quickstartBootstrapExtendedSchema = quickstartBootstrapInputSchema
  .extend({
    admin_email: normalizedEmailSchema.optional(),
    admin_password: z.string().min(8).max(128).optional(),
    admin_name: z.string().trim().min(1).max(120).optional(),
    initial_grant_atoms: atomsSchema.optional(),
    allow_negative_margin: z.boolean().optional(),
  })
  .strict();

type QuickstartStatusRow = {
  has_super_admin: boolean;
  has_active_super_admin: boolean;
  has_channel: boolean;
  has_model: boolean;
};

function matchesBootstrapToken(provided: string | undefined, expected: string): boolean {
  if (!provided) return false;
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

function assertFirstRunAuthConfig(
  deps: ConsoleDeps,
  providedBootstrapToken: string | undefined,
): void {
  if (!deps.config.insecureLocalDev && !deps.config.adminBootstrapToken) {
    throw new GatewayError(
      403,
      "bootstrap_token_required",
      "ADMIN_BOOTSTRAP_TOKEN must be configured before initial bootstrap in production",
    );
  }
  if (
    deps.config.adminBootstrapToken &&
    !matchesBootstrapToken(providedBootstrapToken, deps.config.adminBootstrapToken)
  ) {
    throw new GatewayError(
      403,
      "invalid_bootstrap_token",
      "Invalid or missing admin bootstrap token",
    );
  }
}

export function registerAdminQuickstartRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  app.get("/admin/v1/quickstart/status", async (c) => {
    const [row] = await deps.db<QuickstartStatusRow[]>`
      SELECT
        EXISTS (SELECT 1 FROM public.users WHERE role = 'SUPER_ADMIN') AS has_super_admin,
        EXISTS (
          SELECT 1 FROM public.users WHERE role = 'SUPER_ADMIN' AND disabled = false
        ) AS has_active_super_admin,
        EXISTS (SELECT 1 FROM public.channels WHERE enabled = true) AS has_channel,
        EXISTS (SELECT 1 FROM public.models WHERE enabled = true) AS has_model
    `;
    const hasSuperAdmin = row?.has_super_admin === true;
    const hasActiveSuperAdmin = row?.has_active_super_admin === true;
    const hasChannel = row?.has_channel === true;
    const hasModel = row?.has_model === true;
    const bootstrapTokenConfigured = Boolean(deps.config.adminBootstrapToken);
    const bootstrapLocked =
      !hasSuperAdmin && !deps.config.insecureLocalDev && !bootstrapTokenConfigured;
    return c.json({
      initialized: hasSuperAdmin && hasChannel && hasModel,
      has_super_admin: hasSuperAdmin,
      has_active_super_admin: hasActiveSuperAdmin,
      has_channel: hasChannel,
      has_model: hasModel,
      requires_bootstrap_token: bootstrapTokenConfigured || bootstrapLocked,
      bootstrap_token_configured: bootstrapTokenConfigured,
      bootstrap_locked: bootstrapLocked,
    });
  });

  app.post("/admin/v1/quickstart/bootstrap", async (c) => {
    const ip = getClientIp(c);
    const rateDecision = await deps.authRateLimiter.checkAndConsumeIpAttempt({
      scope: "admin",
      ip: ip ?? "unknown",
      bucket: "quickstart_bootstrap",
      maxAttempts: 20,
      windowSec: 900,
    });
    if (!rateDecision.allowed) {
      throw new RateLimitExceededError(
        "Too many bootstrap attempts; please try again later",
        rateDecision.retryAfterSec,
      );
    }

    const input = await parseJsonBody(c, quickstartBootstrapExtendedSchema);
    const preset = getProviderPresetReadonly(input.provider_preset);
    if (!preset) {
      throw new GatewayError(
        400,
        "invalid_provider_preset",
        `Unknown preset: ${input.provider_preset}`,
      );
    }
    const baseUrl = input.base_url ?? preset.default_base_url;
    if (!baseUrl) {
      throw new GatewayError(
        400,
        "missing_base_url",
        "base_url is required for this provider preset",
      );
    }

    const sessionCheck = await resolveSessionFromRequest({
      db: deps.db,
      config: deps.config,
      audience: "admin",
      cookieHeader: c.req.header("cookie"),
    });
    const providedBootstrapToken = c.req.header("x-admin-bootstrap-token")?.trim();
    const userAgent = c.req.header("user-agent")?.slice(0, 512) ?? null;

    const [preAdminCheck] = await deps.db<{ exists: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM public.users WHERE role = 'SUPER_ADMIN') AS exists
    `;
    const preHasSuperAdmin = preAdminCheck?.exists === true;
    let passwordHash: string | null = null;
    if (preHasSuperAdmin) {
      if (!sessionCheck.ok) {
        throw new GatewayError(sessionCheck.status, sessionCheck.code, sessionCheck.message);
      }
    } else {
      assertFirstRunAuthConfig(deps, providedBootstrapToken);
      if (!input.admin_email || !input.admin_password) {
        throw new GatewayError(
          400,
          "validation_error",
          "admin_email and admin_password are required for initial bootstrap",
        );
      }
      passwordHash = await hashPassword(input.admin_password);
    }

    const seenPublicIds = new Set<string>();
    const dedupedModels = input.models.filter((seed) => {
      if (seenPublicIds.has(seed.public_id)) return false;
      seenPublicIds.add(seed.public_id);
      return true;
    });
    const allowNegativeMargin = input.allow_negative_margin === true;
    const initialGrant = input.initial_grant_atoms ? BigInt(input.initial_grant_atoms) : 0n;

    const result = await deps.db.begin("isolation level read committed", async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${QUICKSTART_BOOTSTRAP_LOCK_KEY})`;

      const [adminExists] = await tx<{ exists: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM public.users WHERE role = 'SUPER_ADMIN') AS exists
      `;
      const hasSuperAdmin = adminExists?.exists === true;

      let actorUser: AuthUserView;
      let organizationId: string;
      let newAdminCookie: string | null = null;

      const decimalsMap = await loadCurrencyDecimalsMap(tx);

      if (!hasSuperAdmin) {
        assertFirstRunAuthConfig(deps, providedBootstrapToken);
        if (!input.admin_email || !input.admin_password) {
          throw new GatewayError(
            400,
            "validation_error",
            "admin_email and admin_password are required for initial bootstrap",
          );
        }
        const effectivePasswordHash = passwordHash ?? (await hashPassword(input.admin_password));
        const validatedDefaultCurrency = input.default_settlement_currency
          ? await assertSettlementCurrencyEnabled(tx, input.default_settlement_currency)
          : undefined;
        const adminName = input.admin_name ?? input.admin_email.split("@")[0] ?? "Admin";
        const [createdUser] = await tx<AuthUserView[]>`
          INSERT INTO public.users (email, email_verified, password_hash, name, role)
          VALUES (${input.admin_email}, true, ${effectivePasswordHash}, ${adminName}, 'SUPER_ADMIN')
          RETURNING
            id,
            email,
            email_verified,
            name,
            avatar_url,
            role,
            disabled,
            to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        `;
        actorUser = createdUser!;
        if (validatedDefaultCurrency) {
          await tx`
            INSERT INTO public.platform_settings (key, value, updated_at)
            VALUES (
              'default_settlement_currency',
              ${tx.json(validatedDefaultCurrency)},
              now()
            )
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
          `;
        }
        const currency = validatedDefaultCurrency ?? (await readDefaultSettlementCurrency(tx));
        const org = await createOrgWithWalletInTx(tx, {
          ownerUserId: actorUser.id,
          name: defaultPersonalOrgName(adminName),
          kind: "PERSONAL",
          settlementCurrency: currency,
          isInternal: true,
        });
        organizationId = org.id;
        const createdSession = await createSessionRecord({
          sql: tx,
          config: deps.config,
          userId: actorUser.id,
          audience: "admin",
          ip,
          userAgent,
        });
        newAdminCookie = createdSession.cookieHeader;
      } else {
        if (!sessionCheck.ok) {
          throw new GatewayError(sessionCheck.status, sessionCheck.code, sessionCheck.message);
        }
        actorUser = sessionCheck.auth.user;
        const [personalOrg] = await tx<{ id: string }[]>`
          SELECT o.id
          FROM public.organizations o
          JOIN public.org_members m ON m.organization_id = o.id
          WHERE m.user_id = ${actorUser.id}::uuid
          ORDER BY (o.kind = 'PERSONAL') DESC, o.created_at ASC
          LIMIT 1
        `;
        if (personalOrg) {
          organizationId = personalOrg.id;
        } else {
          const currency = await readDefaultSettlementCurrency(tx);
          const created = await createOrgWithWalletInTx(tx, {
            ownerUserId: actorUser.id,
            name: defaultPersonalOrgName(actorUser.name || "Admin"),
            kind: "PERSONAL",
            settlementCurrency: currency,
            isInternal: true,
          });
          organizationId = created.id;
        }
      }

      const channelId = fastUuidV7();
      const [rawChannel] = await tx.unsafe<RawChannelRow[]>(
        `INSERT INTO public.channels (id, name, provider_preset, base_url, routing_policy)
         VALUES ($1::uuid, $2, $3, $4, '{}'::jsonb)
         RETURNING ${CHANNEL_COLUMNS}`,
        [channelId, input.channel_name, preset.key, baseUrl],
      );
      const channel = mapChannel(rawChannel!);

      const channelKeyId = fastUuidV7();
      const encryptedSecret = encryptWithKeyring(
        input.api_key,
        deps.config.encryptionKeyring,
        `channel_key:${channelId}:${channelKeyId}`,
      );
      const secretHint = maskSecret(input.api_key);
      const [channelKey] = await tx.unsafe<ChannelKeyView[]>(
        `INSERT INTO public.channel_keys (id, channel_id, label, encrypted_secret, secret_hint)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5)
         RETURNING ${CHANNEL_KEY_COLUMNS}`,
        [channelKeyId, channelId, input.key_label, encryptedSecret, secretHint],
      );

      const effectiveFromIso = await resolveEffectiveFromInTx(tx);
      const models: ModelView[] = [];
      const routes: ModelRouteView[] = [];
      for (const seed of dedupedModels) {
        const [existingRaw] = await tx.unsafe<RawModelRow[]>(
          `SELECT ${MODEL_COLUMNS}
           FROM public.models
           WHERE public_id = $1
           FOR UPDATE`,
          [seed.public_id],
        );
        let model: ModelView;
        if (existingRaw) {
          model = mapModel(existingRaw);
        } else {
          const modelId = fastUuidV7();
          const [insertedRaw] = await tx.unsafe<RawModelRow[]>(
            `INSERT INTO public.models (
               id, public_id, display_name, provider_family, capabilities
             )
             VALUES ($1::uuid, $2, $3, $4, $5::text[])
             RETURNING ${MODEL_COLUMNS}`,
            [
              modelId,
              seed.public_id,
              seed.display_name ?? seed.public_id,
              preset.key,
              [...DEFAULT_MODEL_CAPABILITIES],
            ],
          );
          model = mapModel(insertedRaw!);
        }
        models.push(model);

        const [rawRoute] = await tx.unsafe<RawRouteRow[]>(
          `INSERT INTO public.model_routes (model_id, channel_id, upstream_model_id)
           VALUES ($1::uuid, $2::uuid, $3)
           RETURNING ${ROUTE_COLUMNS}`,
          [model.id, channelId, seed.upstream_model_id],
        );
        routes.push(mapRoute(rawRoute!));

        const supplierRates = seed.supplier_rates_usd ?? { input: "0", output: "0" };
        const customerRates = seed.customer_rates_usd ?? supplierRates;
        const checkNegativeMargin =
          seed.supplier_rates_usd !== undefined && seed.customer_rates_usd !== undefined;
        const sideBundles: readonly (readonly ["SUPPLIER" | "CUSTOMER", typeof supplierRates])[] = [
          ["SUPPLIER", supplierRates],
          ["CUSTOMER", customerRates],
        ];
        for (const [side, rawRates] of sideBundles) {
          const payload = convertLegacyRatesToPriceVersionPayload(rawRates, "USD", decimalsMap);
          if (
            Object.keys(payload.rates).length === 0 &&
            payload.pricingSpec.reasoning_rate === undefined
          ) {
            throw new GatewayError(
              400,
              "validation_error",
              `Quickstart ${side} USD rate card for ${model.public_id} must specify at least one rate`,
            );
          }
          const pvId = fastUuidV7();
          const candidateCard = validateAndPrepareRateCard({
            id: pvId,
            side,
            currency: "USD",
            basis: "PROVIDER_USAGE",
            modelRow: {
              public_id: model.public_id,
              context_window: model.context_window,
              max_output_tokens: model.max_output_tokens,
            },
            operation: "*",
            rates: payload.rates,
            ceilings: payload.ceilings,
            pricingSpec: payload.pricingSpec,
          });
          if (side === "CUSTOMER" && checkNegativeMargin) {
            await assertCustomerMarginInTx(tx, {
              candidateCard,
              modelPublicId: model.public_id,
              effectiveFromIso,
              allowNegativeMargin,
            });
          }
          const nextVersion = await allocateNextPriceVersionInTx(tx, {
            modelId: model.id,
            operation: "*",
            side,
            currency: "USD",
            modelAlreadyLocked: true,
          });
          await insertPriceVersionInTx(tx, {
            id: pvId,
            modelId: model.id,
            operation: "*",
            side,
            currency: "USD",
            basis: "PROVIDER_USAGE",
            rates: payload.rates,
            ceilings: payload.ceilings,
            pricingSpec: payload.pricingSpec,
            version: nextVersion,
            effectiveFrom: effectiveFromIso,
            isDedicated: false,
            source: "MANUAL",
          });
        }
      }

      let demoApiKey: { id: string; key_prefix: string; secret_key: string } | null = null;
      if (input.create_demo_api_key) {
        const generated = generateApiKey();
        const keyHash = hashApiKey(generated.secretKey, deps.config.keyPepper);
        const [insertedKey] = await tx<{ id: string }[]>`
          INSERT INTO public.api_keys (
            organization_id, created_by_user_id, name, key_prefix, key_hash
          )
          VALUES (
            ${organizationId}::uuid,
            ${actorUser.id}::uuid,
            'Quickstart API Key',
            ${generated.keyPrefix},
            ${keyHash}
          )
          RETURNING id
        `;
        demoApiKey = {
          id: insertedKey!.id,
          key_prefix: generated.keyPrefix,
          secret_key: generated.secretKey,
        };
      }

      let grantSyncSnapshot: HydratedOrgBalance | null = null;
      if (initialGrant > 0n) {
        const granted = await grantCreditInTx(tx, {
          organizationId,
          source: "ADMIN_GRANT",
          amountAtoms: initialGrant,
          idempotencyKey: `quickstart_grant:${channelId}`,
          referenceType: "quickstart_bootstrap",
          referenceId: channelId,
        });
        grantSyncSnapshot = granted.syncSnapshot;
      }

      await writeAuditLog(tx, {
        actorUserId: actorUser.id,
        action: "quickstart.bootstrap",
        targetType: "channel",
        targetId: channelId,
        payload: {
          channel_name: channel.name,
          provider_preset: channel.provider_preset,
          model_count: models.length,
          first_run: !hasSuperAdmin,
        },
        ip,
      });

      return {
        channel,
        channel_key: channelKey!,
        models,
        routes,
        demo_api_key: demoApiKey,
        organization_id: organizationId,
        admin_user: actorUser,
        newAdminCookie,
        grantSyncSnapshot,
      };
    });

    if (result.grantSyncSnapshot) {
      await deps.quotaGuard.syncBalance(result.grantSyncSnapshot).catch(() => undefined);
    }

    await deps.invalidator.bumpConfigEpoch();
    if (result.newAdminCookie) {
      appendSetCookie(c, result.newAdminCookie);
    }

    return c.json(
      {
        channel: result.channel,
        channel_key: result.channel_key,
        models: result.models,
        routes: result.routes,
        demo_api_key: result.demo_api_key,
        organization_id: result.organization_id,
        admin_user: result.admin_user,
      },
      201,
    );
  });
}
