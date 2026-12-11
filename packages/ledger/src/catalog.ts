import {
  assertChannelConnectionVerified,
  recordChannelVerification,
} from "./catalog-channel-verification.ts";
import type { SQL } from "bun";
import { and, asc, eq, sql } from "drizzle-orm";
import { canonical, DomainError, type AdaptiveRoutingSetting } from "@gateway/kernel";
import type { Operation } from "@gateway/ai/values";
import {
  channels,
  configEpoch,
  createDrizzle,
  type LedgerDrizzle,
  models,
  plugins,
  priceVersions,
  billingAccountPricingOverrides,
  routes,
  upstreamAccounts,
} from "./schema.ts";
import type {
  AdapterOverrides,
  ChannelRecord,
  EpochStamp,
  ModelRecord,
  PluginPipelineStep,
  BillingAccountPricingOverrideRecord,
  RouteConfiguration,
  RouteRetryPolicy,
  RoutingStrategy,
  UpstreamAccountRecord,
} from "./types.ts";

import { createPluginCatalogOperations } from "./catalog-snapshot.ts";

import { createCatalogAdmissionOperations } from "./catalog-admission.ts";

import { createCatalogPricingOperations } from "./catalog-pricing.ts";

import { readCatalogInventory } from "./catalog-inventory.ts";
import { bumpEpoch } from "./catalog-epoch.ts";
import {
  channelRecord,
  pricingOverrideRecord,
  routeConfiguration,
  upstreamAccountRecord,
} from "./catalog-records.ts";
import { supportsProviderTaskQuery } from "@gateway/ai";
import {
  assertRouteOperationAllowlist,
  assertRoutePluginBindings,
  validateModelRouteChange,
  type ValidateExpandedModelRoutes,
  type ValidateRouteWrite,
} from "./catalog-route-operations.ts";

function routeResult(
  r: typeof routes.$inferSelect,
  epoch: number,
): RouteConfiguration & { config_epoch: number; source_revision: number } {
  return { ...routeConfiguration(r), source_revision: r.sourceRevision, config_epoch: epoch };
}

const catalogCreateCollision = new Error("Catalog record was just created");

async function retryCatalogCreate<T>(
  orm: LedgerDrizzle,
  write: (tx: Parameters<Parameters<LedgerDrizzle["transaction"]>[0]>[0]) => Promise<T>,
): Promise<T> {
  for (;;) {
    try {
      return await orm.transaction(write);
    } catch (error) {
      if (error !== catalogCreateCollision) throw error;
    }
  }
}

export function createCatalogRepository(db: SQL) {
  const orm = createDrizzle(db);

  return {
    readInventory: (knownStamp?: string) => readCatalogInventory(db, knownStamp),

    async getEpoch(): Promise<number> {
      const rows = await orm
        .select({ version: configEpoch.version })
        .from(configEpoch)
        .where(eq(configEpoch.id, 1));
      return rows[0]?.version ?? 0;
    },

    async getEpochStamp(): Promise<EpochStamp> {
      const rows = await orm
        .select({ version: configEpoch.version, lineageToken: configEpoch.lineageToken })
        .from(configEpoch)
        .where(eq(configEpoch.id, 1));
      return {
        version: rows[0]?.version ?? 0,
        lineageToken: rows[0]?.lineageToken ?? "",
      };
    },

    ...createCatalogAdmissionOperations({ db, orm }),
    ...createCatalogPricingOperations({ orm }),

    async upsertUpstreamAccount(input: {
      id?: string;
      name?: string;
      state?: "ACTIVE" | "DISABLED" | "RECONCILE_REQUIRED";
      expected_state?: "ACTIVE" | "DISABLED" | "RECONCILE_REQUIRED";
      source_revision?: number;
    }): Promise<UpstreamAccountRecord & { config_epoch: number; source_revision: number }> {
      const id = input.id ?? crypto.randomUUID();
      const sourceRev = input.source_revision;
      return orm.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(upstreamAccounts)
          .where(eq(upstreamAccounts.id, id))
          .for("update");
        if (existing) {
          if (sourceRev !== undefined && existing.sourceRevision > sourceRev) {
            throw new DomainError(
              "stale_revision",
              "Incoming upstream account revision is older than current Gateway revision",
            );
          }
          if (sourceRev !== undefined && existing.sourceRevision === sourceRev) {
            const [epoch] = await tx
              .select({ version: configEpoch.version })
              .from(configEpoch)
              .where(eq(configEpoch.id, 1));
            return {
              ...upstreamAccountRecord(existing),
              source_revision: existing.sourceRevision,
              config_epoch: epoch!.version,
            };
          }
          if (input.expected_state !== undefined && existing.state !== input.expected_state) {
            throw new DomainError(
              "reconcile_required_conflict",
              `Upstream account state is ${existing.state}, expected ${input.expected_state}`,
            );
          }
          const nextState = input.state ?? existing.state;
          if (
            existing.state === "RECONCILE_REQUIRED" &&
            nextState !== "RECONCILE_REQUIRED" &&
            input.expected_state !== "RECONCILE_REQUIRED"
          ) {
            throw new DomainError(
              "reconcile_required_conflict",
              "Upstream account in RECONCILE_REQUIRED state requires explicit reconciliation",
            );
          }
          if (existing.state !== "ACTIVE" && nextState === "ACTIVE") {
            const roots = await tx.execute<{ currency: string; balance: string }>(sql`
              SELECT currency, balance_atoms::text AS balance
              FROM public.supplier_root_balances
              WHERE account_id = ${id}::uuid
              ORDER BY currency FOR SHARE
            `);
            const cells = await tx.execute<{ currency: string; free: string }>(sql`
              SELECT currency, (balance_atoms - reserved_atoms)::text AS free
              FROM public.supplier_cells
              WHERE account_id = ${id}::uuid
              ORDER BY currency, cell FOR SHARE
            `);
            const free = new Map(roots.map((root) => [root.currency, BigInt(root.balance)]));
            for (const cell of cells) {
              const amount = BigInt(cell.free);
              if (amount < 0n) {
                throw new DomainError(
                  "reconcile_required_conflict",
                  "Supplier funding does not cover its reservations",
                );
              }
              free.set(cell.currency, (free.get(cell.currency) ?? 0n) + amount);
            }
            if ([...free.values()].some((amount) => amount < 0n)) {
              throw new DomainError(
                "reconcile_required_conflict",
                "Supplier funding does not cover its reservations",
              );
            }
          }
          const [r] = await tx
            .update(upstreamAccounts)
            .set({
              name: input.name ?? existing.name,
              state: nextState,
              revision: sql`${upstreamAccounts.revision} + 1`,
              ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
              updatedAt: sql`now()`,
            })
            .where(eq(upstreamAccounts.id, id))
            .returning();
          const epoch = await bumpEpoch(tx);
          return {
            ...upstreamAccountRecord(r!),
            source_revision: r!.sourceRevision,
            config_epoch: epoch,
          };
        }
        if (input.name === undefined)
          throw new DomainError("not_found", "Upstream account not found");
        const [r] = await tx
          .insert(upstreamAccounts)
          .values({
            id,
            name: input.name,
            state: input.state ?? "ACTIVE",
            ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
          })
          .returning();
        const epoch = await bumpEpoch(tx);
        return {
          ...upstreamAccountRecord(r!),
          source_revision: r!.sourceRevision,
          config_epoch: epoch,
        };
      });
    },

    async listUpstreamAccounts(): Promise<(UpstreamAccountRecord & { source_revision: number })[]> {
      const rows = await orm.select().from(upstreamAccounts).orderBy(asc(upstreamAccounts.name));
      return rows.map((r) => ({ ...upstreamAccountRecord(r), source_revision: r.sourceRevision }));
    },

    async listChannels(): Promise<
      (Omit<ChannelRecord, "secret_ciphertext"> & { source_revision: number })[]
    > {
      const rows = await orm.select().from(channels).orderBy(asc(channels.name));
      return rows.map((r) => {
        const { secret_ciphertext: _secret, ...channel } = channelRecord(r);
        return { ...channel, source_revision: r.sourceRevision };
      });
    },

    async getChannelAdapterVersionId(id: string): Promise<string | undefined> {
      const [row] = await orm
        .select({ providerId: channels.adapterVersionId })
        .from(channels)
        .where(eq(channels.id, id));
      return row ? row.providerId : undefined;
    },

    verifyChannelConnection: (id: string, connectionRevision: number, ok: boolean) =>
      recordChannelVerification(orm, id, connectionRevision, ok),

    async upsertChannel(input: {
      id?: string;
      account_id: string;
      name: string;
      adapter_version_id?: string;
      base_url: string;
      secret_ciphertext?: string;
      rpm: number;
      concurrency: number;
      state?: import("@gateway/kernel").ChannelState;
      routing_policy?: Record<string, unknown>;
      adapter_config?: AdapterOverrides;
      source_revision?: number;
      expected_connection_revision?: number;
    }): Promise<ChannelRecord & { config_epoch: number; source_revision: number }> {
      const id = input.id ?? crypto.randomUUID();
      const routingPolicy = input.routing_policy ?? {};
      const adapterConfig = input.adapter_config ?? {};
      const sourceRev = input.source_revision;
      return retryCatalogCreate(orm, async (tx) => {
        const [existing] = await tx
          .select()
          .from(channels)
          .where(eq(channels.id, id))
          .for("no key update");
        const state = input.state ?? existing?.state ?? "DRAFT";
        if (input.state === "ACTIVE") {
          if (
            existing?.state === "ACTIVE" &&
            sourceRev !== undefined &&
            sourceRev === existing.sourceRevision &&
            existing.connectionRevision === input.expected_connection_revision
          ) {
            const [epoch] = await tx
              .select({ version: configEpoch.version })
              .from(configEpoch)
              .where(eq(configEpoch.id, 1));
            return {
              ...channelRecord(existing),
              source_revision: existing.sourceRevision,
              config_epoch: epoch!.version,
            };
          }
          assertChannelConnectionVerified(existing, input, adapterConfig);
        }
        if (existing && sourceRev !== undefined && existing.sourceRevision > sourceRev) {
          throw new DomainError(
            "stale_revision",
            "Incoming channel revision is older than current Gateway revision",
          );
        }
        if (
          existing &&
          new URL(existing.baseUrl).origin !== new URL(input.base_url).origin &&
          (!input.secret_ciphertext || input.secret_ciphertext === existing.secretCiphertext)
        ) {
          throw new DomainError(
            "invalid_channel_secret",
            "Changing a channel origin requires credentials for the new destination",
          );
        }
        const effectiveSecret = input.secret_ciphertext ?? existing?.secretCiphertext;
        if (effectiveSecret === undefined) {
          throw new DomainError(
            "invalid_channel_secret",
            "api_key is required when creating a channel",
          );
        }
        const requestedProvider = input.adapter_version_id ?? existing?.adapterVersionId;
        if (!requestedProvider)
          throw new DomainError("invalid_plugin_binding", "Channel requires an adapter version");
        if (existing && existing.adapterVersionId !== requestedProvider) {
          throw new DomainError(
            "plugin_release_conflict",
            "Use a plugin release to change an existing channel binding",
          );
        }
        const [provider] = await tx
          .select({ id: plugins.id })
          .from(plugins)
          .where(
            and(
              eq(plugins.id, requestedProvider),
              eq(plugins.capability, "PROVIDER"),
              eq(plugins.enabled, true),
            ),
          )
          .for("share");
        if (!provider) {
          throw new DomainError(
            "invalid_plugin_binding",
            "Channel requires an enabled provider revision",
          );
        }
        const configuration = {
          accountId: input.account_id,
          name: input.name,
          adapterVersionId: provider.id,
          baseUrl: input.base_url,
          rpm: input.rpm,
          concurrency: input.concurrency,
          state,
          routingPolicy,
          adapterConfig,
          ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
        };
        const [r] = existing
          ? await tx
              .update(channels)
              .set({
                ...configuration,
                ...(input.secret_ciphertext !== undefined
                  ? { secretCiphertext: input.secret_ciphertext }
                  : {}),
                configRevision: sql`${channels.configRevision} + 1`,
                updatedAt: sql`now()`,
              })
              .where(eq(channels.id, id))
              .returning()
          : await tx
              .insert(channels)
              .values({ id, ...configuration, secretCiphertext: effectiveSecret })
              .onConflictDoNothing({ target: channels.id })
              .returning();
        if (!r) {
          if (!existing) throw catalogCreateCollision;
          throw new DomainError("plugin_release_conflict", "Channel binding could not be updated");
        }
        const epoch = await bumpEpoch(tx);
        return {
          ...channelRecord(r),
          source_revision: r.sourceRevision,
          config_epoch: epoch,
        };
      });
    },

    async upsertModel(
      input: {
        name: string;
        creation_id?: string;
        operations: Operation[];
        routing_strategy?: RoutingStrategy;
        adaptive_routing?: AdaptiveRoutingSetting;
        max_output_tokens: number;
        context_length?: number | null;
        enabled?: boolean;
        source_revision?: number;
        expected_source_revision?: number;
      },
      validate?: ValidateExpandedModelRoutes,
    ): Promise<ModelRecord & { config_epoch: number; source_revision: number }> {
      const sourceRev = input.source_revision;
      const configuration = {
        operations: input.operations,
        routingStrategy: input.routing_strategy ?? "WEIGHTED",
        maxOutputTokens: input.max_output_tokens,
        enabled: input.enabled ?? true,
      };
      const adaptiveRouting =
        input.adaptive_routing === false ? sql`'false'::jsonb` : input.adaptive_routing;
      const result = (r: typeof models.$inferSelect, epoch: number) => ({
        name: r.name,
        operations: r.operations,
        routing_strategy: r.routingStrategy,
        adaptive_routing: r.adaptiveRouting,
        max_output_tokens: r.maxOutputTokens,
        context_length: r.contextLength,
        enabled: r.enabled,
        source_revision: r.sourceRevision,
        config_epoch: epoch,
      });

      return retryCatalogCreate(orm, async (tx) => {
        const [existing] = await tx
          .select()
          .from(models)
          .where(eq(models.name, input.name))
          .for("update");
        const contextLength =
          input.context_length === undefined
            ? (existing?.contextLength ?? null)
            : input.context_length;
        if (contextLength !== null && contextLength < configuration.maxOutputTokens) {
          throw new DomainError(
            "invalid_model_context",
            "Context length must cover the maximum output tokens",
          );
        }
        if (existing && (existing.managedByRelease || input.creation_id)) {
          if (input.creation_id && existing.creationId !== input.creation_id)
            throw new DomainError("model_already_exists", "Model name already exists");
          const unchanged =
            canonical(configuration.operations) === canonical(existing.operations) &&
            configuration.routingStrategy === existing.routingStrategy &&
            configuration.maxOutputTokens === existing.maxOutputTokens &&
            contextLength === existing.contextLength &&
            configuration.enabled === existing.enabled &&
            canonical(
              input.adaptive_routing === undefined
                ? existing.adaptiveRouting
                : input.adaptive_routing,
            ) === canonical(existing.adaptiveRouting);
          if (sourceRev === existing.sourceRevision && unchanged) {
            const [epoch] = await tx
              .select({ version: configEpoch.version })
              .from(configEpoch)
              .where(eq(configEpoch.id, 1));
            return result(existing, epoch!.version);
          }
          if (
            input.creation_id ||
            input.expected_source_revision !== existing.sourceRevision ||
            sourceRev === undefined ||
            sourceRev <= existing.sourceRevision
          ) {
            throw new DomainError(
              "model_onboarding_conflict",
              "Model requires its current accepted version",
            );
          }
        }
        const values = {
          name: input.name,
          ...configuration,
          contextLength,
          adaptiveRouting: adaptiveRouting ?? null,
          ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
        };
        if (!existing) {
          const [created] = await tx
            .insert(models)
            .values({ ...values, ...(input.creation_id ? { creationId: input.creation_id } : {}) })
            .onConflictDoNothing({ target: models.name })
            .returning();
          if (!created) throw catalogCreateCollision;
          return result(created, await bumpEpoch(tx));
        }
        const checked = await validateModelRouteChange(
          tx,
          input.name,
          existing,
          configuration,
          validate,
        );
        const rows = await tx
          .insert(models)
          .values(values)
          .onConflictDoUpdate({
            target: models.name,
            setWhere: existing?.managedByRelease
              ? eq(models.sourceRevision, existing.sourceRevision)
              : sourceRev === undefined
                ? eq(models.managedByRelease, false)
                : sql`NOT ${models.managedByRelease} AND ${models.sourceRevision} <= ${sourceRev}`,
            set: {
              ...configuration,
              contextLength,
              ...(adaptiveRouting !== undefined ? { adaptiveRouting } : {}),
              ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
            },
          })
          .returning();
        if (!rows[0]) {
          const [current] = await tx
            .select({ managed: models.managedByRelease })
            .from(models)
            .where(eq(models.name, input.name));
          if (current?.managed) {
            throw new DomainError(
              "model_onboarding_conflict",
              "Model requires its current accepted version",
            );
          }
          throw new DomainError(
            "stale_revision",
            "Incoming model revision is older than current Gateway revision",
          );
        }
        return result(rows[0], await bumpEpoch(tx, checked));
      });
    },

    async upsertRoute(
      input: {
        id?: string;
        model_name: string;
        channel_id: string;
        upstream_model: string;
        operation_allowlist?: Operation[] | null;
        priority?: number;
        weight?: number;
        billing_price_id: string;
        cost_version_id: string;
        request_policy?: Record<string, unknown>;
        adapter_overrides?: AdapterOverrides;
        plugin_pipeline?: PluginPipelineStep[];
        retry_policy?: RouteRetryPolicy;
        enabled?: boolean;
        source_revision?: number;
        expected_source_revision?: number;
      },
      validate?: ValidateRouteWrite,
    ): Promise<RouteConfiguration & { config_epoch: number; source_revision: number }> {
      const id = input.id ?? crypto.randomUUID();
      const priority = input.priority ?? 0;
      const weight = input.weight ?? 1;
      const requestPolicy = input.request_policy ?? {};
      const adapterOverrides = input.adapter_overrides ?? {};
      const retryPolicy = input.retry_policy ?? {};
      const enabled = input.enabled ?? true;
      const sourceRev = input.source_revision;
      return retryCatalogCreate(orm, async (tx) => {
        const [model] = await tx
          .select({ operations: models.operations })
          .from(models)
          .where(eq(models.name, input.model_name))
          .for("share");
        if (!model) throw new DomainError("not_found", "Model not found");
        const allowlist = input.operation_allowlist ?? null;
        assertRouteOperationAllowlist(allowlist, model.operations);
        const effective = allowlist ?? model.operations;
        const [existing] = await tx.select().from(routes).where(eq(routes.id, id)).for("update");
        if (existing && existing.modelName !== input.model_name) {
          throw new DomainError("route_release_conflict", "Route model name cannot change");
        }
        const pluginPipeline = input.plugin_pipeline ?? existing?.pluginPipeline ?? [];
        const configuration = {
          channelId: input.channel_id,
          upstreamModel: input.upstream_model,
          operationAllowlist: allowlist,
          priority,
          weight,
          billingPriceId: input.billing_price_id,
          costVersionId: input.cost_version_id,
          requestPolicy,
          adapterOverrides,
          retryPolicy,
          enabled,
        };
        let revision = sourceRev;
        if (existing) {
          const proposed = { ...configuration, pluginPipeline, modelName: input.model_name };
          const previous = Object.fromEntries(
            Object.keys(proposed).map((key) => [key, existing[key as keyof typeof proposed]]),
          );
          const unchanged = canonical(proposed) === canonical(previous);
          if (existing.managedByRelease || input.expected_source_revision !== undefined) {
            if (sourceRev === existing.sourceRevision && unchanged) {
              const [epoch] = await tx
                .select({ version: configEpoch.version })
                .from(configEpoch)
                .where(eq(configEpoch.id, 1));
              return routeResult(existing, epoch!.version);
            }
            if (
              input.expected_source_revision !== existing.sourceRevision ||
              sourceRev === undefined ||
              sourceRev <= existing.sourceRevision
            ) {
              throw new DomainError(
                "route_release_conflict",
                "Route requires its current accepted version",
              );
            }
          } else if (
            sourceRev !== undefined &&
            (sourceRev < existing.sourceRevision ||
              (sourceRev === existing.sourceRevision && !unchanged))
          ) {
            throw new DomainError("stale_revision", "Route revision is already in use");
          }
          revision ??= unchanged ? existing.sourceRevision : existing.sourceRevision + 1;
        }
        if (enabled && (pluginPipeline.length || adapterOverrides.tokenizer)) {
          await assertRoutePluginBindings(
            tx,
            input.channel_id,
            input.upstream_model,
            pluginPipeline,
            adapterOverrides,
          );
        }
        const source = revision === undefined ? {} : { sourceRevision: revision };
        const pipelineMatch =
          input.plugin_pipeline === undefined
            ? undefined
            : sql`${routes.pluginPipeline} = ${JSON.stringify(pluginPipeline)}::text::jsonb`;
        const [row] = existing
          ? await tx
              .update(routes)
              .set({ ...configuration, ...source })
              .where(and(eq(routes.id, id), pipelineMatch))
              .returning()
          : await tx
              .insert(routes)
              .values({
                id,
                modelName: input.model_name,
                ...configuration,
                pluginPipeline,
                ...source,
              })
              .onConflictDoNothing({ target: routes.id })
              .returning();
        if (!row) {
          if (!existing) throw catalogCreateCollision;
          throw new DomainError(
            "plugin_release_conflict",
            "Use a plugin release to change an existing route pipeline",
          );
        }
        if (enabled && effective.includes("videos")) {
          const [provider] = await tx
            .select({ config: plugins.providerConfig })
            .from(channels)
            .innerJoin(plugins, eq(channels.adapterVersionId, plugins.id))
            .where(
              and(
                eq(channels.id, input.channel_id),
                eq(plugins.capability, "PROVIDER"),
                eq(plugins.enabled, true),
              ),
            );
          if (!supportsProviderTaskQuery(provider?.config)) {
            throw new DomainError(
              "invalid_plugin_binding",
              "Video adapter does not query by task ID",
            );
          }
        }
        const checked = validate?.(
          { ...routeConfiguration(row), operations: effective },
          existing ? routeConfiguration(existing) : null,
        );
        const epoch = await bumpEpoch(tx, checked);
        return routeResult(row, epoch);
      });
    },

    ...createPluginCatalogOperations({ orm }),

    async upsertPricingOverride(input: {
      id?: string;
      billing_account_id: string;
      model_name: string;
      operation?: string;
      override_kind: "EXACT_PRICE" | "MULTIPLIER";
      billing_price_id?: string | null;
      multiplier_numerator?: string | null;
      multiplier_denominator?: string | null;
      enabled?: boolean;
      source_revision?: number;
    }): Promise<
      BillingAccountPricingOverrideRecord & { config_epoch: number; source_revision: number }
    > {
      const id = input.id ?? crypto.randomUUID();
      const operation = input.operation ?? "*";
      const enabled = input.enabled ?? true;
      const sourceRev = input.source_revision;
      const billingPriceId =
        input.override_kind === "EXACT_PRICE" ? (input.billing_price_id ?? null) : null;
      const num =
        input.override_kind === "MULTIPLIER" ? (input.multiplier_numerator ?? null) : null;
      const den =
        input.override_kind === "MULTIPLIER" ? (input.multiplier_denominator ?? null) : null;
      return orm.transaction(async (tx) => {
        if (billingPriceId) {
          const [pr] = await tx
            .select({ id: priceVersions.id, side: priceVersions.side })
            .from(priceVersions)
            .where(eq(priceVersions.id, billingPriceId));
          if (!pr || pr.side !== "CUSTOMER") {
            throw new DomainError(
              "invalid_price_override",
              "Exact price override requires an existing CUSTOMER price version",
            );
          }
        }
        const fields = {
          overrideKind: input.override_kind,
          billingPriceId,
          multiplierNumerator: num,
          multiplierDenominator: den,
          enabled,
          ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
        };
        const rows = await tx
          .insert(billingAccountPricingOverrides)
          .values({
            id,
            billingAccountId: input.billing_account_id,
            modelName: input.model_name,
            operation,
            ...fields,
          })
          .onConflictDoUpdate({
            target: [
              billingAccountPricingOverrides.billingAccountId,
              billingAccountPricingOverrides.modelName,
              billingAccountPricingOverrides.operation,
            ],
            ...(sourceRev !== undefined
              ? { setWhere: sql`${billingAccountPricingOverrides.sourceRevision} <= ${sourceRev}` }
              : {}),
            set: { ...fields, updatedAt: sql`now()` },
          })
          .returning();
        if (!rows[0]) {
          throw new DomainError(
            "stale_revision",
            "Incoming pricing override revision is older than current Gateway revision",
          );
        }
        const epoch = await bumpEpoch(tx);
        const r = rows[0]!;
        return {
          ...pricingOverrideRecord(r),
          source_revision: r.sourceRevision,
          config_epoch: epoch,
        };
      });
    },

    async listPricingOverrides(
      billingAccountId?: string,
    ): Promise<BillingAccountPricingOverrideRecord[]> {
      const rows = await orm
        .select()
        .from(billingAccountPricingOverrides)
        .where(
          billingAccountId
            ? eq(billingAccountPricingOverrides.billingAccountId, billingAccountId)
            : undefined,
        )
        .orderBy(
          asc(billingAccountPricingOverrides.billingAccountId),
          asc(billingAccountPricingOverrides.modelName),
          asc(billingAccountPricingOverrides.operation),
        );
      return rows.map(pricingOverrideRecord);
    },
  };
}
