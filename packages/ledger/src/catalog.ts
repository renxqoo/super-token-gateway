import type { SQL } from "bun";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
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
  ChannelKind,
  ChannelRecord,
  EpochStamp,
  ModelRecord,
  PluginPipelineStep,
  BillingAccountPricingOverrideRecord,
  RouteRecord,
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
  routeRecord,
  upstreamAccountRecord,
} from "./catalog-records.ts";
import { supportsProviderTaskQuery } from "@gateway/ai";

function routeResult(
  r: typeof routes.$inferSelect,
  epoch: number,
): RouteRecord & { config_epoch: number; source_revision: number } {
  return { ...routeRecord(r), source_revision: r.sourceRevision, config_epoch: epoch };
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
      name: string;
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
              name: input.name,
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

    async getChannelProviderId(id: string): Promise<string | null | undefined> {
      const [row] = await orm
        .select({ providerId: channels.providerPluginId })
        .from(channels)
        .where(eq(channels.id, id));
      return row ? row.providerId : undefined;
    },

    async upsertChannel(input: {
      id?: string;
      account_id: string;
      name: string;
      kind: ChannelKind;
      provider_plugin_id?: string | null;
      base_url: string;
      secret_ciphertext?: string;
      rpm: number;
      concurrency: number;
      enabled?: boolean;
      routing_policy?: Record<string, unknown>;
      adapter_config?: AdapterOverrides;
      source_revision?: number;
    }): Promise<ChannelRecord & { config_epoch: number; source_revision: number }> {
      const id = input.id ?? crypto.randomUUID();
      const enabled = input.enabled ?? true;
      const routingPolicy = input.routing_policy ?? {};
      const adapterConfig = input.adapter_config ?? {};
      const sourceRev = input.source_revision;
      return retryCatalogCreate(orm, async (tx) => {
        const [existing] = await tx
          .select({
            providerId: channels.providerPluginId,
            baseUrl: channels.baseUrl,
            secretCiphertext: channels.secretCiphertext,
            sourceRevision: channels.sourceRevision,
          })
          .from(channels)
          .where(eq(channels.id, id))
          .for("no key update");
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
        const requestedProvider = input.provider_plugin_id ?? existing?.providerId;
        const providerWhere = requestedProvider
          ? eq(plugins.id, requestedProvider)
          : and(eq(plugins.name, input.kind), eq(plugins.builtin, true));
        const [provider] = await tx
          .select({ id: plugins.id })
          .from(plugins)
          .where(and(providerWhere, eq(plugins.capability, "PROVIDER"), eq(plugins.enabled, true)))
          .orderBy(desc(plugins.createdAt), asc(plugins.id))
          .limit(1)
          .for("share");
        if ((enabled || input.provider_plugin_id) && !provider) {
          throw new DomainError(
            "invalid_plugin_binding",
            "Channel requires an enabled provider revision",
          );
        }
        const providerPluginId = provider?.id ?? null;
        if (existing?.providerId && existing.providerId !== providerPluginId) {
          throw new DomainError(
            "plugin_release_conflict",
            "Use a plugin release to change an existing channel binding",
          );
        }
        const configuration = {
          accountId: input.account_id,
          name: input.name,
          kind: input.kind,
          providerPluginId,
          baseUrl: input.base_url,
          rpm: input.rpm,
          concurrency: input.concurrency,
          enabled,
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
        if (existing && existing.providerId !== r.providerPluginId) {
          const payload = JSON.stringify({
            bindings: [
              {
                id: r.id,
                provider_plugin_id: r.providerPluginId,
                config_revision: r.configRevision,
              },
            ],
          });
          await tx.execute(sql`
          INSERT INTO public.outbox_events (event_id, kind, payload)
          VALUES (gen_random_uuid(), 'catalog.channel_bindings_changed', ${payload}::text::jsonb)
        `);
        }
        return {
          ...channelRecord(r),
          source_revision: r.sourceRevision,
          config_epoch: epoch,
        };
      });
    },

    async upsertModel(input: {
      name: string;
      operations: Operation[];
      routing_strategy?: RoutingStrategy;
      adaptive_routing?: AdaptiveRoutingSetting;
      max_output_tokens: number;
      enabled?: boolean;
      source_revision?: number;
      expected_source_revision?: number;
    }): Promise<ModelRecord & { config_epoch: number; source_revision: number }> {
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
        enabled: r.enabled,
        source_revision: r.sourceRevision,
        config_epoch: epoch,
      });

      return orm.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(models)
          .where(eq(models.name, input.name))
          .for("update");
        if (existing?.managedByRelease) {
          const unchanged =
            canonical(configuration.operations) === canonical(existing.operations) &&
            configuration.routingStrategy === existing.routingStrategy &&
            configuration.maxOutputTokens === existing.maxOutputTokens &&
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
        const rows = await tx
          .insert(models)
          .values({
            name: input.name,
            ...configuration,
            adaptiveRouting: adaptiveRouting ?? null,
            ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
          })
          .onConflictDoUpdate({
            target: models.name,
            setWhere: existing?.managedByRelease
              ? eq(models.sourceRevision, existing.sourceRevision)
              : sourceRev === undefined
                ? eq(models.managedByRelease, false)
                : sql`NOT ${models.managedByRelease} AND ${models.sourceRevision} <= ${sourceRev}`,
            set: {
              ...configuration,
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
        return result(rows[0], await bumpEpoch(tx));
      });
    },

    async upsertRoute(input: {
      id?: string;
      model_name: string;
      channel_id: string;
      upstream_model: string;
      operations: Operation[];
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
    }): Promise<RouteRecord & { config_epoch: number; source_revision: number }> {
      const id = input.id ?? crypto.randomUUID();
      const priority = input.priority ?? 0;
      const weight = input.weight ?? 1;
      const requestPolicy = input.request_policy ?? {};
      const adapterOverrides = input.adapter_overrides ?? {};
      const retryPolicy = input.retry_policy ?? {};
      const enabled = input.enabled ?? true;
      const sourceRev = input.source_revision;
      return retryCatalogCreate(orm, async (tx) => {
        const [existing] = await tx.select().from(routes).where(eq(routes.id, id)).for("update");
        const pluginPipeline = input.plugin_pipeline ?? existing?.pluginPipeline ?? [];
        const configuration = {
          channelId: input.channel_id,
          upstreamModel: input.upstream_model,
          operations: input.operations,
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
              sourceRev <= existing.sourceRevision ||
              existing.modelName !== input.model_name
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
          const contentIds = new Set(
            pluginPipeline.filter((step) => step.enabled !== false).map((step) => step.plugin_id),
          );
          const tokenizerId = adapterOverrides.tokenizer?.plugin_id;
          const ids = tokenizerId ? [...contentIds, tokenizerId] : [...contentIds];
          const available = ids.length
            ? await tx
                .select({
                  id: plugins.id,
                  capability: plugins.capability,
                  manifest: plugins.manifest,
                })
                .from(plugins)
                .where(and(inArray(plugins.id, ids), eq(plugins.enabled, true)))
                .orderBy(asc(plugins.id))
                .for("share")
            : [];
          for (const plugin of available) {
            if (plugin.capability === "CONTENT") contentIds.delete(plugin.id);
          }
          if (contentIds.size) {
            throw new DomainError(
              "invalid_plugin_binding",
              "Route requires an enabled content plugin",
            );
          }
          if (tokenizerId) {
            const tokenizer = available.find(
              (plugin) => plugin.id === tokenizerId && plugin.capability === "TOKENIZER",
            );
            const profile = tokenizer?.manifest.tokenizer as
              { upstream_model?: unknown; provider?: unknown } | undefined;
            const [provider] = await tx
              .select({ name: plugins.name })
              .from(channels)
              .innerJoin(plugins, eq(channels.providerPluginId, plugins.id))
              .where(eq(channels.id, input.channel_id));
            if (
              !provider ||
              profile?.provider !== provider.name ||
              profile?.upstream_model !== input.upstream_model
            ) {
              throw new DomainError(
                "invalid_plugin_binding",
                "Route tokenizer must match the enabled provider and upstream model",
              );
            }
          }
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
        const epoch = await bumpEpoch(tx);
        if (enabled && input.operations.includes("videos")) {
          const [provider] = await tx
            .select({ config: plugins.providerConfig })
            .from(channels)
            .innerJoin(plugins, eq(channels.providerPluginId, plugins.id))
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
