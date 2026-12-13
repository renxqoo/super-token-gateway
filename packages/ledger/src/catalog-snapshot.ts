import type {
  PluginCapability,
  PluginKind,
  WebhookPluginConfig,
  WasmPluginManifest,
  PluginRecord,
  ConfigSnapshot,
  UpstreamAccountRecord,
  ChannelRecord,
  ChannelRuntimeOverrideRecord,
  ModelRecord,
  PriceVersionRecord,
  PricingModifierRecord,
  FxRateVersionRecord,
  RouteRecord,
  BillingAccountPricingOverrideRecord,
} from "./types.ts";
import type { ProviderPluginConfig } from "@gateway/ai";
import { catalogDigest, bumpEpoch, pluginRegistrationDigest } from "./catalog-epoch.ts";
import { canonical, DomainError } from "@gateway/kernel";
import {
  plugins,
  configEpoch,
  billingAccounts,
  apiKeys,
  upstreamAccounts,
  channels,
  channelRuntimeOverrides,
  models,
  priceVersions,
  pricingModifiers,
  fxRateVersions,
  billingAccountPricingOverrides,
  routes,
  pluginRevocations,
  type LedgerDrizzle,
} from "./schema.ts";
import { and, eq, gt, isNull, asc, desc, inArray } from "drizzle-orm";
import {
  apiKeyRecord,
  billingAccountRecord,
  channelRecord,
  pricingOverrideRecord,
  routeConfiguration,
  upstreamAccountRecord,
} from "./catalog-records.ts";

const pluginMetaColumns = {
  id: plugins.id,
  name: plugins.name,
  version: plugins.version,
  capability: plugins.capability,
  kind: plugins.kind,
  digest: plugins.digest,
  webhookConfig: plugins.webhookConfig,
  providerConfig: plugins.providerConfig,
  signature: plugins.signature,
  signingKeyId: plugins.signingKeyId,
  manifest: plugins.manifest,
  enabled: plugins.enabled,
  builtin: plugins.builtin,
  createdAt: plugins.createdAt,
};

function pluginMetaRecord(
  row: Omit<typeof plugins.$inferSelect, "wasmBytes">,
): Omit<PluginRecord, "wasm_bytes"> {
  return {
    id: row.id,
    name: row.name,
    version: row.version,
    capability: row.capability,
    kind: row.kind,
    digest: row.digest,
    webhook_config: row.webhookConfig,
    provider_config: row.providerConfig,
    signature: row.signature,
    signing_key_id: row.signingKeyId,
    manifest: row.manifest,
    enabled: row.enabled,
    builtin: row.builtin,
    created_at: row.createdAt,
  };
}

function pluginRecord(row: typeof plugins.$inferSelect): PluginRecord {
  return {
    ...pluginMetaRecord(row),
    wasm_bytes: row.wasmBytes ? new Uint8Array(row.wasmBytes) : null,
  };
}

async function loadSnapshotIndex<Row extends { id: string }, Value>(
  previous: ReadonlyMap<string, Value> | undefined,
  page: (after: string | undefined, limit: number) => Promise<Row[]>,
  keyOf: (row: Row) => string,
  record: (row: Row) => Value,
) {
  const limit = 2048;
  const index = new Map<string, Value>();
  let after: string | undefined;
  for (;;) {
    const rows = await page(after, limit);
    for (const row of rows) {
      const key = keyOf(row);
      const value = record(row);
      const prior = previous?.get(key);
      index.set(key, prior !== undefined && Bun.deepEquals(prior, value, true) ? prior : value);
    }
    if (rows.length < limit) return index;
    after = rows.at(-1)!.id;
  }
}

export function createPluginCatalogOperations({ orm }: { orm: LedgerDrizzle }) {
  return {
    async upsertPlugin(input: {
      id?: string;
      name: string;
      version: string;
      capability?: PluginCapability;
      kind: PluginKind;
      wasm_bytes?: Uint8Array | null;
      webhook_config?: WebhookPluginConfig | null;
      provider_config?: ProviderPluginConfig | null;
      signature?: string | null;
      signing_key_id?: string | null;
      manifest?: WasmPluginManifest | Record<string, unknown>;
    }): Promise<PluginRecord & { config_epoch: number }> {
      const id = input.id ?? crypto.randomUUID();
      const capability: PluginCapability = input.capability ?? "CONTENT";
      const wasmBytes = input.wasm_bytes ?? null;
      const webhookConfig = input.webhook_config ?? null;
      const providerConfig = input.provider_config ?? null;
      const manifest = (input.manifest ?? {}) as Record<string, unknown>;
      const signature = input.signature ?? null;
      const signingKeyId = input.signing_key_id ?? null;
      const digest = wasmBytes
        ? catalogDigest(wasmBytes)
        : pluginRegistrationDigest({
            name: input.name,
            version: input.version,
            capability,
            kind: input.kind,
            webhook_config: webhookConfig,
            provider_config: providerConfig,
            manifest,
          });
      return orm.transaction(async (tx) => {
        const rows = await tx
          .insert(plugins)
          .values({
            id,
            name: input.name,
            version: input.version,
            capability,
            kind: input.kind,
            digest,
            wasmBytes,
            webhookConfig,
            providerConfig,
            signature,
            signingKeyId,
            manifest,
            enabled: false,
          })
          .onConflictDoNothing({ target: [plugins.name, plugins.version] })
          .returning();
        const [r] =
          rows.length > 0
            ? rows
            : await tx
                .select()
                .from(plugins)
                .where(and(eq(plugins.name, input.name), eq(plugins.version, input.version)));
        if (
          !r ||
          (input.id !== undefined && r.id !== input.id) ||
          digest !== r.digest ||
          capability !== r.capability ||
          input.kind !== r.kind ||
          signature !== r.signature ||
          signingKeyId !== r.signingKeyId ||
          canonical(manifest) !== canonical(r.manifest) ||
          canonical(providerConfig) !== canonical(r.providerConfig) ||
          canonical(webhookConfig) !== canonical(r.webhookConfig)
        ) {
          throw new DomainError(
            "plugin_revision_conflict",
            "Plugin revisions are immutable. Choose a new version.",
          );
        }
        const epoch =
          rows.length > 0
            ? await bumpEpoch(tx)
            : (
                await tx
                  .select({ version: configEpoch.version })
                  .from(configEpoch)
                  .where(eq(configEpoch.id, 1))
              )[0]!.version;
        return { ...pluginRecord(r), config_epoch: epoch };
      });
    },

    async getPlugin(id: string): Promise<PluginRecord | null> {
      const [row] = await orm.select().from(plugins).where(eq(plugins.id, id));
      return row ? pluginRecord(row) : null;
    },

    async listPlugins(capability?: PluginCapability): Promise<Omit<PluginRecord, "wasm_bytes">[]> {
      const base = orm.select(pluginMetaColumns).from(plugins);
      const rows = await (
        capability ? base.where(eq(plugins.capability, capability)) : base
      ).orderBy(asc(plugins.name), asc(plugins.version));
      return rows.map(pluginMetaRecord);
    },

    async loadSnapshot(previous?: ConfigSnapshot): Promise<ConfigSnapshot> {
      const {
        epochRows,
        billingAccountMap,
        keysByVerifier,
        accountRows,
        channelRows,
        modelRows,
        priceRows,
        overrideRows,
        modifierRows,
        fxRateRows,
        routeRows,
        pluginMetaRows,
        wasmBytesById,
        revokedRows,
        runtimeOverrideRows,
      } = await orm.transaction(
        async (tx) => {
          const [
            epochRows,
            billingAccountMap,
            keysByVerifier,
            accountRows,
            channelRows,
            modelRows,
            priceRows,
            overrideRows,
            modifierRows,
            fxRateRows,
            routeRows,
            pluginMetaRows,
            revokedRows,
            runtimeOverrideRows,
          ] = await Promise.all([
            tx
              .select({
                version: configEpoch.version,
                lineageToken: configEpoch.lineageToken,
                requestReservationPolicy: configEpoch.requestReservationPolicy,
              })
              .from(configEpoch)
              .where(eq(configEpoch.id, 1)),
            loadSnapshotIndex(
              previous?.billingAccounts,
              (after, limit) =>
                tx
                  .select()
                  .from(billingAccounts)
                  .where(after ? gt(billingAccounts.id, after) : undefined)
                  .orderBy(asc(billingAccounts.id))
                  .limit(limit),
              (row) => row.id,
              (row) => ({ ...billingAccountRecord(row), source_revision: row.sourceRevision }),
            ),
            loadSnapshotIndex(
              previous?.keysByVerifier,
              (after, limit) =>
                tx
                  .select()
                  .from(apiKeys)
                  .where(after ? gt(apiKeys.id, after) : undefined)
                  .orderBy(asc(apiKeys.id))
                  .limit(limit),
              (row) => row.verifier,
              apiKeyRecord,
            ),
            tx.select().from(upstreamAccounts),
            tx.select().from(channels),
            tx.select().from(models),
            tx.select().from(priceVersions),
            tx
              .select()
              .from(billingAccountPricingOverrides)
              .where(eq(billingAccountPricingOverrides.enabled, true)),
            tx
              .select()
              .from(pricingModifiers)
              .where(eq(pricingModifiers.enabled, true))
              .orderBy(
                asc(pricingModifiers.layer),
                asc(pricingModifiers.priority),
                asc(pricingModifiers.id),
              ),
            tx
              .select()
              .from(fxRateVersions)
              .where(isNull(fxRateVersions.cancelledAt))
              .orderBy(desc(fxRateVersions.effectiveFrom), desc(fxRateVersions.id)),
            tx
              .select()
              .from(routes)
              .where(eq(routes.enabled, true))
              .orderBy(asc(routes.modelName), desc(routes.priority), asc(routes.id)),
            tx
              .select(pluginMetaColumns)
              .from(plugins)
              .where(eq(plugins.enabled, true))
              .orderBy(desc(plugins.createdAt), asc(plugins.id)),
            tx.select({ id: pluginRevocations.pluginId }).from(pluginRevocations),
            tx.select().from(channelRuntimeOverrides),
          ]);
          const missingWasmIds: string[] = [];
          for (const row of pluginMetaRows) {
            if (row.kind !== "WASM") continue;
            const prev = previous?.plugins.get(row.id);
            if (!prev || prev.digest !== row.digest || !prev.wasm_bytes) {
              missingWasmIds.push(row.id);
            }
          }
          const wasmBytesById = new Map<string, Uint8Array | null>();
          if (missingWasmIds.length > 0) {
            const binaryRows = await tx
              .select({ id: plugins.id, wasmBytes: plugins.wasmBytes })
              .from(plugins)
              .where(inArray(plugins.id, missingWasmIds));
            for (const row of binaryRows) {
              wasmBytesById.set(row.id, row.wasmBytes ? new Uint8Array(row.wasmBytes) : null);
            }
          }
          return {
            epochRows,
            billingAccountMap,
            keysByVerifier,
            accountRows,
            channelRows,
            modelRows,
            priceRows,
            overrideRows,
            modifierRows,
            fxRateRows,
            routeRows,
            pluginMetaRows,
            wasmBytesById,
            revokedRows,
            runtimeOverrideRows,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );

      const accountMap = new Map<string, UpstreamAccountRecord>();
      for (const r of accountRows) accountMap.set(r.id, upstreamAccountRecord(r));

      const channelMap = new Map<string, ChannelRecord>();
      for (const r of channelRows) channelMap.set(r.id, channelRecord(r));

      const channelRuntimeOverrideMap = new Map<string, ChannelRuntimeOverrideRecord>();
      for (const r of runtimeOverrideRows) {
        channelRuntimeOverrideMap.set(r.channelId, {
          channel_id: r.channelId,
          mode: r.mode,
          weight_factor: Number(r.weightFactor),
          reason: r.reason ?? null,
          expires_at: r.expiresAt ? r.expiresAt.toISOString() : null,
          updated_by: r.updatedBy ?? null,
          updated_at: r.updatedAt.toISOString(),
        });
      }

      const modelMap = new Map<string, ModelRecord>();
      for (const r of modelRows) {
        modelMap.set(r.name, {
          name: r.name,
          operations: r.operations,
          routing_strategy: r.routingStrategy,
          adaptive_routing: r.adaptiveRouting,
          max_output_tokens: r.maxOutputTokens,
          context_length: r.contextLength,
          enabled: r.enabled,
        });
      }

      const priceMap = new Map<string, PriceVersionRecord>();
      for (const r of priceRows) {
        priceMap.set(r.id, {
          id: r.id,
          side: r.side,
          currency: r.currency,
          basis: r.basis,
          rates: r.rates,
          ceilings: r.ceilings,
          ...(r.pricingSpec ? { pricing_spec: r.pricingSpec } : {}),
          source_digest: r.sourceDigest,
        });
      }

      const routesByModel = new Map<string, RouteRecord[]>();
      for (const r of routeRows) {
        const model = modelMap.get(r.modelName)!;
        const configuration = routeConfiguration(r);
        const rec = {
          ...configuration,
          operations: configuration.operation_allowlist ?? model.operations,
        };
        const list = routesByModel.get(rec.model_name);
        if (list) list.push(rec);
        else routesByModel.set(rec.model_name, [rec]);
      }

      const pluginMap = new Map<string, PluginRecord>();
      for (const r of pluginMetaRows) {
        const cachedBytes =
          r.kind === "WASM" && !wasmBytesById.has(r.id)
            ? (previous?.plugins.get(r.id)?.wasm_bytes ?? null)
            : (wasmBytesById.get(r.id) ?? null);
        const rec: PluginRecord = { ...pluginMetaRecord(r), wasm_bytes: cachedBytes };
        pluginMap.set(rec.id, rec);
      }

      const pricingOverridesByBillingAccount = new Map<
        string,
        BillingAccountPricingOverrideRecord[]
      >();
      for (const r of overrideRows) {
        const rec = pricingOverrideRecord(r);
        const list = pricingOverridesByBillingAccount.get(rec.billing_account_id);
        if (list) list.push(rec);
        else pricingOverridesByBillingAccount.set(rec.billing_account_id, [rec]);
      }

      const snapshotModifiers: PricingModifierRecord[] = modifierRows.map((r) => ({
        id: r.id,
        layer: r.layer,
        kind: r.kind,
        stacking: r.stacking,
        priority: r.priority,
        enabled: r.enabled,
        effective_from: r.effectiveFrom ? r.effectiveFrom.toISOString() : null,
        effective_to: r.effectiveTo ? r.effectiveTo.toISOString() : null,
        time_windows: r.timeWindows ?? null,
        match: r.match,
        multiplier_numerator: r.multiplierNumerator,
        multiplier_denominator: r.multiplierDenominator,
        rate_card_price_version_id: r.rateCardPriceVersionId,
      }));

      const snapshotFxRates: FxRateVersionRecord[] = fxRateRows.map((r) => ({
        id: r.id,
        base_currency: r.baseCurrency,
        quote_currency: r.quoteCurrency,
        rate_numerator: r.rateNumerator,
        rate_denominator: r.rateDenominator,
        effective_from: r.effectiveFrom.toISOString(),
        effective_to: r.effectiveTo ? r.effectiveTo.toISOString() : null,
        source_digest: r.sourceDigest,
      }));

      return {
        epoch: epochRows[0]?.version ?? 0,
        ...(epochRows[0]?.requestReservationPolicy && {
          requestReservationPolicy: epochRows[0].requestReservationPolicy,
        }),
        lineageToken: epochRows[0]?.lineageToken ?? "",
        billingAccounts: billingAccountMap,
        keysByVerifier,
        accounts: accountMap,
        channels: channelMap,
        channelRuntimeOverrides: channelRuntimeOverrideMap,
        models: modelMap,
        prices: priceMap,
        pricingOverridesByBillingAccount,
        pricingModifiers: snapshotModifiers,
        fxRateVersions: snapshotFxRates,
        routesByModel,
        plugins: pluginMap,
        revokedPlugins: new Set(revokedRows.map(({ id }) => id)),
      };
    },
  };
}
