import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SQL } from "bun";
import type { DeclarativeProviderConfig, ProviderAdapterOverrides } from "@gateway/ai";
import type { Operation } from "@gateway/ai/values";
import { completeDeclarativeProviderConfigSchema } from "@gateway/contracts";
import { canonical, parseDecimalToAtoms, validateRateCard } from "@gateway/kernel";
import {
  createPluginReleaseRepository,
  type createCatalogRepository,
  type createLedgerEngine,
  type PluginReleaseChange,
} from "@gateway/ledger";
import { decrypt, encrypt } from "@gateway/runtime";
import {
  deterministicUuid,
  inferProviderBrand,
  modelContextSpec,
  parseChannelModelMapping,
  parseChannelModels,
  parseOneAsterBillingExpr,
  type ParsedPricingCard,
  type ClassifiedChannel,
} from "./lib.ts";

export type SourceChannel = {
  id: number;
  type: number;
  key: string;
  status: number;
  name: string;
  weight: number;
  base_url: string;
  models: string;
  model_mapping: string | null;
  priority: number;
  setting: string | null;
  settings: string | null;
};

export type SourceModel = {
  id: number;
  model_name: string;
  description: string | null;
  status: number;
  tags: string | null;
};

function maskSecret(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 2) return "***";
  if (trimmed.length <= 12) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 6)}***${trimmed.slice(-4)}`;
}

const PROVIDER_PLUGIN_MANIFEST_PATHS = [
  "../../plugins/kie/kie-claude.plugin.json",
  "../../plugins/kie/kie-responses.plugin.json",
  "../../plugins/kie/kie-openai.plugin.json",
  "../../plugins/new-api/new-api-anthropic.plugin.json",
  "../../plugins/new-api/new-api-openai.plugin.json",
  "../../plugins/new-api/new-api-gemini.plugin.json",
] as const;

const LEGACY_INLINE_PLUGIN_NAMES = [
  "kie_claude_bearer",
  "kie_responses",
  "tianshu_anthropic",
] as const;

type ProviderPluginManifest = {
  name: string;
  version: string;
  capability: "PROVIDER";
  kind: "DECLARATIVE";
  provider_config: DeclarativeProviderConfig;
};

function loadProviderPluginManifests(): ProviderPluginManifest[] {
  return PROVIDER_PLUGIN_MANIFEST_PATHS.map((relativePath) => {
    const raw = JSON.parse(readFileSync(new URL(relativePath, import.meta.url), "utf8")) as Record<
      string,
      unknown
    >;
    if (
      typeof raw.name !== "string" ||
      typeof raw.version !== "string" ||
      raw.capability !== "PROVIDER" ||
      raw.kind !== "DECLARATIVE"
    ) {
      throw new Error(`Invalid provider plugin manifest ${relativePath}`);
    }
    const providerConfig = completeDeclarativeProviderConfigSchema.parse(
      raw.provider_config,
    ) as DeclarativeProviderConfig;
    return {
      name: raw.name,
      version: raw.version,
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      provider_config: providerConfig,
    };
  });
}

export type CatalogMigrationResult = {
  upstreamAccountsCount: number;
  channelUuidBySourceId: Map<number, string>;
  channelNameBySourceId: Map<number, string>;
  modelsMigrated: number;
  routesMigrated: number;
};

type ActiveModel = { card: ParsedPricingCard; operations: Operation[] };

export function planActiveModels(
  channels: ReadonlyArray<{ source: Pick<SourceChannel, "models">; classified: ClassifiedChannel }>,
  expressions: Record<string, string>,
) {
  const models = new Map<string, ActiveModel>();
  for (const { source, classified } of channels) {
    if (!classified.active || classified.phase2Media) continue;
    for (const name of parseChannelModels(source.models)) {
      let plan = models.get(name);
      if (!plan) {
        const expr = expressions[name];
        if (!expr) throw new Error(`Missing billing_setting.billing_expr for active model ${name}`);
        const spec = modelContextSpec(name);
        const card = parseOneAsterBillingExpr(expr, spec.contextLength, spec.maxOutputTokens, {
          splitAnthropicCacheWriteTtl: name.toLowerCase().startsWith("claude-"),
        });
        validateRateCard(
          {
            id: name,
            side: "CUSTOMER",
            basis: "PROVIDER_USAGE",
            currency: "USD",
            rates: card.rates,
            ceilings: card.ceilings,
            ...card.pricing_spec,
          },
          { requireCeilings: true },
        );
        const operations: Operation[] = card.rates.images
          ? ["images", "image_edits"]
          : card.rates.image_output_tokens
            ? ["gemini"]
            : ["chat", "responses", "messages", "gemini"];
        plan = { card, operations };
        models.set(name, plan);
      }
      if (
        (plan.card.rates.images && classified.providerName !== "new-api-openai") ||
        (plan.card.rates.image_output_tokens && classified.providerName !== "new-api-gemini")
      ) {
        throw new Error(
          `Unsupported image adapter for model ${name} on ${classified.providerName}`,
        );
      }
    }
  }
  return models;
}

export async function migrateCatalogAndPricing(deps: {
  consoleDb: SQL;
  ledgerDb: SQL;
  catalog: ReturnType<typeof createCatalogRepository>;
  ledger: ReturnType<typeof createLedgerEngine>;
  encryptionKey: string;
  classifiedChannels: Array<{ source: SourceChannel; classified: ClassifiedChannel }>;
  allModels: SourceModel[];
  activeModels: Map<string, ActiveModel>;
}): Promise<CatalogMigrationResult> {
  const {
    consoleDb,
    ledgerDb,
    catalog,
    ledger,
    encryptionKey,
    classifiedChannels,
    allModels,
    activeModels,
  } = deps;

  const providerIdByName = new Map<string, string>();
  const pluginReleases = createPluginReleaseRepository(ledgerDb);
  const manifests = loadProviderPluginManifests();
  const pendingReleaseChanges: PluginReleaseChange[] = [];

  for (const manifest of manifests) {
    const pluginId = deterministicUuid(`plugin:${manifest.name}:${manifest.version}`);
    const rec = await catalog.upsertPlugin({
      id: pluginId,
      name: manifest.name,
      version: manifest.version,
      capability: manifest.capability,
      kind: manifest.kind,
      provider_config: manifest.provider_config,
    });
    if (!rec.enabled) {
      pendingReleaseChanges.push({
        before: { plugin_id: rec.id, available: false },
        after: { plugin_id: rec.id, available: true },
      });
    }
    providerIdByName.set(manifest.name, rec.id);
  }

  for (const { source: ch, classified } of classifiedChannels) {
    const channelId = deterministicUuid(`channel:${ch.id}`);
    const desiredAdapterId = providerIdByName.get(classified.providerName);
    if (!desiredAdapterId) {
      throw new Error(`Missing provider plugin ${classified.providerName} for channel ${ch.id}`);
    }
    const existing = await ledgerDb<{ adapter_version_id: string }[]>`
      SELECT adapter_version_id::text FROM public.channels WHERE id = ${channelId}::uuid
    `;
    const currentAdapterId = existing[0]?.adapter_version_id;
    if (currentAdapterId && currentAdapterId !== desiredAdapterId) {
      pendingReleaseChanges.push({
        before: { channel_id: channelId, adapter_version_id: currentAdapterId },
        after: { channel_id: channelId, adapter_version_id: desiredAdapterId },
      });
    }
  }

  const currentPluginIds = [...providerIdByName.values()];
  const managedPluginNames = [...LEGACY_INLINE_PLUGIN_NAMES, ...manifests.map((m) => m.name)];
  const stalePlugins = await ledgerDb<{ id: string }[]>`
    SELECT id::text FROM public.plugins
    WHERE builtin = false
      AND name = ANY(${managedPluginNames}::text[])
      AND NOT (id = ANY(${currentPluginIds}::uuid[]))
      AND enabled = true
  `;
  for (const row of stalePlugins) {
    pendingReleaseChanges.push({
      before: { plugin_id: row.id, available: true },
      after: { plugin_id: row.id, available: false },
    });
  }

  if (pendingReleaseChanges.length > 0) {
    const expectedEpoch = await catalog.getEpoch();
    const requestDigest = createHash("sha256")
      .update(canonical(pendingReleaseChanges))
      .digest("hex");
    await pluginReleases.publish({
      id: crypto.randomUUID(),
      actor: "migration:oneaster",
      request_digest: requestDigest,
      expected_epoch: expectedEpoch,
      changes: pendingReleaseChanges,
      rollback_of: null,
    });
  }

  const upstreamAccountSpecs = [
    { slug: "kie", name: "KIE" },
    { slug: "tianshu", name: "Tianshu" },
    { slug: "mi-oneaster", name: "MI OneAster" },
  ] as const;
  const upstreamAccountIdBySlug = new Map<string, string>();
  const supplierInitialAtoms = parseDecimalToAtoms("1000");

  const existingUpstreamRows = await ledgerDb<{ id: string }[]>`
    SELECT id::text FROM public.upstream_accounts
  `;
  const existingUpstreamIds = new Set(existingUpstreamRows.map((r) => r.id));

  for (const spec of upstreamAccountSpecs) {
    const accountId = deterministicUuid(`upstream-account:${spec.slug}`);
    upstreamAccountIdBySlug.set(spec.slug, accountId);
    const upResult = await catalog.upsertUpstreamAccount({
      id: accountId,
      name: spec.name,
      state: "ACTIVE",
      ...(existingUpstreamIds.has(accountId) ? {} : { source_revision: 1 }),
    });
    const upRev = Math.max(1, upResult.source_revision);
    await consoleDb`
      INSERT INTO public.upstream_accounts (
        id, name, state, desired_revision, synced_revision, sync_status
      )
      VALUES (${accountId}::uuid, ${spec.name}, 'ACTIVE', ${upRev}, ${upRev}, 'SYNCED')
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        state = 'ACTIVE',
        desired_revision = GREATEST(upstream_accounts.desired_revision, EXCLUDED.desired_revision),
        synced_revision = GREATEST(upstream_accounts.synced_revision, EXCLUDED.synced_revision),
        sync_status = 'SYNCED',
        updated_at = now()
    `;
    await ledger.rechargeSupplier({
      account_id: accountId,
      currency: "USD",
      amount_atoms: supplierInitialAtoms,
      external_ref: `migration:oneaster:supplier:${spec.slug}:initial-1000usd`,
      reason: "migration:oneaster:initial_supplier_1000_usd",
    });
  }

  const channelUuidBySourceId = new Map<number, string>();
  const channelNameBySourceId = new Map<number, string>();

  for (const { source: ch, classified } of classifiedChannels) {
    const channelId = deterministicUuid(`channel:${ch.id}`);
    channelUuidBySourceId.set(ch.id, channelId);
    channelNameBySourceId.set(ch.id, ch.name);
    const accountId = upstreamAccountIdBySlug.get(classified.upstreamAccountSlug)!;
    const adapterVersionId = providerIdByName.get(classified.providerName);
    if (!adapterVersionId) {
      throw new Error(`Missing provider plugin ${classified.providerName} for channel ${ch.id}`);
    }
    const ciphertext = encrypt(ch.key, encryptionKey, channelId);
    const keyHint = maskSecret(ch.key);

    const existingChannel = await ledgerDb<
      {
        name: string;
        base_url: string;
        secret_ciphertext: string;
        state: string;
        connection_revision: string;
        config_revision: string;
        source_revision: string;
        adapter_config: ProviderAdapterOverrides;
      }[]
    >`
      SELECT name, base_url, secret_ciphertext, state, connection_revision::text,
             config_revision::text, source_revision::text, adapter_config
      FROM public.channels WHERE id = ${channelId}::uuid
    `;
    const existingRow = existingChannel[0];
    const existingAdapterConfig = existingRow?.adapter_config ?? {};
    const effectiveAdapterConfig =
      Object.keys(classified.adapterConfig).length > 0
        ? classified.adapterConfig
        : existingAdapterConfig;
    const targetState = classified.active ? "ACTIVE" : "PAUSED";
    const adapterConfigChanged =
      existingRow !== undefined &&
      canonical(effectiveAdapterConfig) !== canonical(existingAdapterConfig);
    const baseUrlChanged = existingRow !== undefined && existingRow.base_url !== classified.baseUrl;
    const originChanged =
      existingRow !== undefined &&
      new URL(existingRow.base_url).origin !== new URL(classified.baseUrl).origin;
    let secretChanged = false;
    if (existingRow) {
      try {
        secretChanged = decrypt(existingRow.secret_ciphertext, encryptionKey, channelId) !== ch.key;
      } catch {
        secretChanged = true;
      }
    }
    const nameChanged = existingRow !== undefined && existingRow.name !== ch.name;
    const stateChanged = existingRow !== undefined && existingRow.state !== targetState;
    const connectionChanged = baseUrlChanged || secretChanged || adapterConfigChanged;

    let connectionRevision = Number(existingRow?.connection_revision ?? "1");
    let configRevision = Number(existingRow?.config_revision ?? "1");
    let sourceRevision = Number(existingRow?.source_revision ?? "1");
    if (!existingRow) {
      const draft = await catalog.upsertChannel({
        id: channelId,
        account_id: accountId,
        name: ch.name,
        adapter_version_id: adapterVersionId,
        base_url: classified.baseUrl,
        secret_ciphertext: ciphertext,
        adapter_config: effectiveAdapterConfig,
        rpm: 1_000_000,
        concurrency: 1000,
        state: classified.active ? "DRAFT" : "PAUSED",
        source_revision: sourceRevision,
      });
      connectionRevision = draft.connection_revision;
      configRevision = draft.config_revision;
      sourceRevision = draft.source_revision;
      if (classified.active) {
        await catalog.verifyChannelConnection(channelId, connectionRevision, true);
        const activeChannel = await catalog.upsertChannel({
          id: channelId,
          account_id: accountId,
          name: ch.name,
          adapter_version_id: adapterVersionId,
          base_url: classified.baseUrl,
          adapter_config: effectiveAdapterConfig,
          rpm: 1_000_000,
          concurrency: 1000,
          state: "ACTIVE",
          source_revision: sourceRevision,
          expected_connection_revision: connectionRevision,
        });
        configRevision = activeChannel.config_revision;
        sourceRevision = activeChannel.source_revision;
      }
    } else if (connectionChanged || stateChanged || nameChanged) {
      sourceRevision += 1;
      const includeSecret = secretChanged || originChanged;
      if (!classified.active) {
        const paused = await catalog.upsertChannel({
          id: channelId,
          account_id: accountId,
          name: ch.name,
          adapter_version_id: adapterVersionId,
          base_url: classified.baseUrl,
          ...(includeSecret ? { secret_ciphertext: ciphertext } : {}),
          adapter_config: effectiveAdapterConfig,
          rpm: 1_000_000,
          concurrency: 1000,
          state: "PAUSED",
          source_revision: sourceRevision,
        });
        connectionRevision = paused.connection_revision;
        configRevision = paused.config_revision;
        sourceRevision = paused.source_revision;
      } else if (connectionChanged || existingRow.state !== "ACTIVE") {
        if (connectionChanged) {
          const updated = await catalog.upsertChannel({
            id: channelId,
            account_id: accountId,
            name: ch.name,
            adapter_version_id: adapterVersionId,
            base_url: classified.baseUrl,
            ...(includeSecret ? { secret_ciphertext: ciphertext } : {}),
            adapter_config: effectiveAdapterConfig,
            rpm: 1_000_000,
            concurrency: 1000,
            state: "PAUSED",
            source_revision: sourceRevision,
          });
          connectionRevision = updated.connection_revision;
          configRevision = updated.config_revision;
          sourceRevision = updated.source_revision;
        }
        await catalog.verifyChannelConnection(channelId, connectionRevision, true);
        const activeChannel = await catalog.upsertChannel({
          id: channelId,
          account_id: accountId,
          name: ch.name,
          adapter_version_id: adapterVersionId,
          base_url: classified.baseUrl,
          adapter_config: effectiveAdapterConfig,
          rpm: 1_000_000,
          concurrency: 1000,
          state: "ACTIVE",
          source_revision: sourceRevision,
          expected_connection_revision: connectionRevision,
        });
        configRevision = activeChannel.config_revision;
        sourceRevision = activeChannel.source_revision;
      } else {
        const renamed = await catalog.upsertChannel({
          id: channelId,
          account_id: accountId,
          name: ch.name,
          adapter_version_id: adapterVersionId,
          base_url: classified.baseUrl,
          adapter_config: effectiveAdapterConfig,
          rpm: 1_000_000,
          concurrency: 1000,
          state: "ACTIVE",
          source_revision: sourceRevision,
          expected_connection_revision: connectionRevision,
        });
        configRevision = renamed.config_revision;
        sourceRevision = renamed.source_revision;
      }
    }

    const adapterConfigJson = JSON.stringify(effectiveAdapterConfig);
    await consoleDb`
      INSERT INTO public.channels (
        id, account_id, name, adapter_version_id, provider_binding_revision, base_url,
        key_hint, secret_sync_pending, rpm, concurrency, state, adapter_config,
        connection_revision, verified_connection_revision, desired_revision, synced_revision, sync_status
      )
      VALUES (
        ${channelId}::uuid, ${accountId}::uuid, ${ch.name}, ${adapterVersionId}::uuid,
        ${configRevision}, ${classified.baseUrl}, ${keyHint}, false, 1000000, 1000,
        ${targetState}, ${adapterConfigJson}::text::jsonb, ${connectionRevision},
        ${classified.active ? connectionRevision : null}, ${sourceRevision}, ${sourceRevision}, 'SYNCED'
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        adapter_version_id = EXCLUDED.adapter_version_id,
        provider_binding_revision = EXCLUDED.provider_binding_revision,
        base_url = EXCLUDED.base_url,
        key_hint = EXCLUDED.key_hint,
        state = EXCLUDED.state,
        adapter_config = EXCLUDED.adapter_config,
        connection_revision = EXCLUDED.connection_revision,
        verified_connection_revision = EXCLUDED.verified_connection_revision,
        desired_revision = GREATEST(channels.desired_revision, EXCLUDED.desired_revision),
        synced_revision = GREATEST(channels.synced_revision, EXCLUDED.synced_revision),
        sync_status = 'SYNCED',
        updated_at = now()
    `;
  }

  const sourceModelByName = new Map(allModels.map((m) => [m.model_name, m]));
  const allModelNames = new Set<string>([
    ...allModels.map((m) => m.model_name),
    ...classifiedChannels.flatMap(({ source }) => parseChannelModels(source.models)),
  ]);
  const customerPriceByModel = new Map<string, string>();
  const supplierPriceByModel = new Map<string, string>();

  for (const modelName of [...allModelNames].sort()) {
    const activeModel = activeModels.get(modelName);
    const enabled = activeModel !== undefined;
    const meta = sourceModelByName.get(modelName);
    const spec = modelContextSpec(modelName);
    const brand = inferProviderBrand(modelName);
    const tags = (meta?.tags ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    let marketPriceVersionId: string | null = null;
    if (activeModel) {
      const parsedCard = activeModel.card;
      const cardFingerprint = canonical(parsedCard);
      const customerPriceId = deterministicUuid(
        `price:customer:USD:${modelName}:${cardFingerprint}`,
      );
      const supplierPriceId = deterministicUuid(
        `price:supplier:USD:${modelName}:${cardFingerprint}`,
      );
      const customerTemplateId = deterministicUuid(`pricing-template:customer:${modelName}`);
      const supplierTemplateId = deterministicUuid(`pricing-template:supplier:${modelName}`);

      await catalog.createPriceVersion({
        id: customerPriceId,
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: parsedCard.rates,
        ceilings: parsedCard.ceilings,
        pricing_spec: parsedCard.pricing_spec,
      });
      await catalog.createPriceVersion({
        id: supplierPriceId,
        side: "SUPPLIER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: parsedCard.rates,
        ceilings: parsedCard.ceilings,
        pricing_spec: parsedCard.pricing_spec,
      });
      customerPriceByModel.set(modelName, customerPriceId);
      supplierPriceByModel.set(modelName, supplierPriceId);
      marketPriceVersionId = customerPriceId;

      for (const entry of [
        {
          tplId: customerTemplateId,
          priceId: customerPriceId,
          name: `${modelName} · Customer USD`,
          side: "CUSTOMER" as const,
        },
        {
          tplId: supplierTemplateId,
          priceId: supplierPriceId,
          name: `${modelName} · Supplier USD (1:1)`,
          side: "SUPPLIER" as const,
        },
      ]) {
        await consoleDb`
          INSERT INTO public.pricing_templates (
            id, name, side, currency, basis, rates, ceilings, pricing_spec,
            current_price_version_id, desired_revision, synced_revision, sync_status
          )
          VALUES (
            ${entry.tplId}::uuid, ${entry.name}, ${entry.side}, 'USD', 'PROVIDER_USAGE',
            ${JSON.stringify(parsedCard.rates)}::text::jsonb,
            ${JSON.stringify(parsedCard.ceilings)}::text::jsonb,
            ${parsedCard.pricing_spec ? JSON.stringify(parsedCard.pricing_spec) : null}::text::jsonb,
            ${entry.priceId}::uuid, 1, 1, 'SYNCED'
          )
          ON CONFLICT (id) DO UPDATE SET
            rates = EXCLUDED.rates,
            ceilings = EXCLUDED.ceilings,
            pricing_spec = EXCLUDED.pricing_spec,
            current_price_version_id = EXCLUDED.current_price_version_id,
            desired_revision = CASE
              WHEN pricing_templates.current_price_version_id IS DISTINCT FROM EXCLUDED.current_price_version_id
                THEN pricing_templates.desired_revision + 1
              ELSE pricing_templates.desired_revision
            END,
            synced_revision = CASE
              WHEN pricing_templates.current_price_version_id IS DISTINCT FROM EXCLUDED.current_price_version_id
                THEN pricing_templates.desired_revision + 1
              ELSE pricing_templates.synced_revision
            END,
            sync_status = 'SYNCED',
            updated_at = now()
        `;
        await consoleDb`
          INSERT INTO public.price_version_snapshots (
            id, template_id, side, currency, basis, rates, ceilings, pricing_spec
          )
          VALUES (
            ${entry.priceId}::uuid, ${entry.tplId}::uuid, ${entry.side}, 'USD', 'PROVIDER_USAGE',
            ${JSON.stringify(parsedCard.rates)}::text::jsonb,
            ${JSON.stringify(parsedCard.ceilings)}::text::jsonb,
            ${parsedCard.pricing_spec ? JSON.stringify(parsedCard.pricing_spec) : null}::text::jsonb
          )
          ON CONFLICT (id) DO NOTHING
        `;
      }
    }

    const existingModelRows = await ledgerDb<{ name: string }[]>`
      SELECT name FROM public.models WHERE name = ${modelName}
    `;
    const operations: Operation[] = activeModel?.operations ?? ["chat"];
    const modelResult = await catalog.upsertModel({
      name: modelName,
      operations,
      routing_strategy: "WEIGHTED",
      max_output_tokens: spec.maxOutputTokens,
      context_length: spec.contextLength,
      enabled,
      ...(existingModelRows.length > 0 ? {} : { source_revision: 1 }),
    });
    const modelRev = Math.max(1, modelResult.source_revision);

    await consoleDb`
      INSERT INTO public.model_catalog (
        name, display_name, provider_brand, description, context_length, max_output_tokens,
        operations, routing_strategy, tags, market_price_version_id, is_public, enabled,
        desired_revision, synced_revision, sync_status
      )
      VALUES (
        ${modelName}, ${modelName}, ${brand}, ${(meta?.description ?? "").trim()},
        ${spec.contextLength}, ${spec.maxOutputTokens}, ${operations}::text[], 'WEIGHTED',
        ${tags}::text[], ${marketPriceVersionId}::uuid, ${enabled}, ${enabled}, ${modelRev}, ${modelRev}, 'SYNCED'
      )
      ON CONFLICT (name) DO UPDATE SET
        provider_brand = EXCLUDED.provider_brand,
        context_length = EXCLUDED.context_length,
        max_output_tokens = EXCLUDED.max_output_tokens,
        operations = EXCLUDED.operations,
        market_price_version_id = EXCLUDED.market_price_version_id,
        is_public = EXCLUDED.is_public,
        enabled = EXCLUDED.enabled,
        desired_revision = GREATEST(model_catalog.desired_revision, EXCLUDED.desired_revision),
        synced_revision = GREATEST(model_catalog.synced_revision, EXCLUDED.synced_revision),
        sync_status = 'SYNCED',
        updated_at = now()
    `;
  }

  const existingRouteRows = await ledgerDb<
    {
      id: string;
      model_name: string;
      channel_id: string;
      upstream_model: string;
      priority: number;
      weight: number;
      billing_price_id: string;
      cost_version_id: string;
      enabled: boolean;
    }[]
  >`
    SELECT id::text, model_name, channel_id::text, upstream_model, priority, weight,
           billing_price_id::text, cost_version_id::text, enabled
    FROM public.routes
  `;
  const existingRouteIds = new Set(existingRouteRows.map((row) => row.id));
  const managedChannelIds = new Set(channelUuidBySourceId.values());
  const migratedActiveRouteIds = new Set<string>();

  let routesMigrated = 0;
  for (const { source: ch, classified } of classifiedChannels) {
    if (!classified.active || classified.phase2Media) continue;
    const channelId = channelUuidBySourceId.get(ch.id)!;
    const mapping = parseChannelModelMapping(ch.model_mapping);
    const models = parseChannelModels(ch.models);
    const weight = ch.weight > 0 ? ch.weight : 1;

    for (const modelName of models) {
      const billingPriceId = customerPriceByModel.get(modelName);
      const costVersionId = supplierPriceByModel.get(modelName);
      if (!billingPriceId || !costVersionId) continue;
      const routeId = deterministicUuid(`route:${ch.id}:${modelName}`);
      migratedActiveRouteIds.add(routeId);
      const upstreamModel = mapping[modelName] ?? modelName;

      const routeResult = await catalog.upsertRoute({
        id: routeId,
        model_name: modelName,
        channel_id: channelId,
        upstream_model: upstreamModel,
        priority: ch.priority,
        weight,
        billing_price_id: billingPriceId,
        cost_version_id: costVersionId,
        adapter_overrides: {},
        enabled: true,
        ...(existingRouteIds.has(routeId) ? {} : { source_revision: 1 }),
      });
      const routeRev = Math.max(1, routeResult.source_revision);

      await consoleDb`
        INSERT INTO public.routes (
          id, model_name, channel_id, upstream_model, priority, weight,
          billing_price_id, cost_version_id, adapter_overrides, enabled, template_price_sync,
          desired_revision, synced_revision, sync_status
        )
        VALUES (
          ${routeId}::uuid, ${modelName}, ${channelId}::uuid, ${upstreamModel},
          ${ch.priority}, ${weight}, ${billingPriceId}::uuid, ${costVersionId}::uuid,
          '{}'::jsonb,
          true, false, ${routeRev}, ${routeRev}, 'SYNCED'
        )
        ON CONFLICT (id) DO UPDATE SET
          upstream_model = EXCLUDED.upstream_model,
          priority = EXCLUDED.priority,
          weight = EXCLUDED.weight,
          billing_price_id = EXCLUDED.billing_price_id,
          cost_version_id = EXCLUDED.cost_version_id,
          adapter_overrides = EXCLUDED.adapter_overrides,
          enabled = true,
          desired_revision = GREATEST(routes.desired_revision, EXCLUDED.desired_revision),
          synced_revision = GREATEST(routes.synced_revision, EXCLUDED.synced_revision),
          sync_status = 'SYNCED',
          updated_at = now()
      `;
      routesMigrated++;
    }
  }

  for (const staleRoute of existingRouteRows) {
    if (
      !staleRoute.enabled ||
      !managedChannelIds.has(staleRoute.channel_id) ||
      migratedActiveRouteIds.has(staleRoute.id)
    ) {
      continue;
    }
    const disabled = await catalog.upsertRoute({
      id: staleRoute.id,
      model_name: staleRoute.model_name,
      channel_id: staleRoute.channel_id,
      upstream_model: staleRoute.upstream_model,
      priority: staleRoute.priority,
      weight: staleRoute.weight,
      billing_price_id: staleRoute.billing_price_id,
      cost_version_id: staleRoute.cost_version_id,
      adapter_overrides: {},
      enabled: false,
    });
    const rev = Math.max(1, disabled.source_revision);
    await consoleDb`
      UPDATE public.routes
      SET enabled = false,
          desired_revision = GREATEST(desired_revision, ${rev}),
          synced_revision = GREATEST(synced_revision, ${rev}),
          sync_status = 'SYNCED',
          updated_at = now()
      WHERE id = ${staleRoute.id}::uuid
    `;
  }

  return {
    upstreamAccountsCount: upstreamAccountSpecs.length,
    channelUuidBySourceId,
    channelNameBySourceId,
    modelsMigrated: allModelNames.size,
    routesMigrated,
  };
}
