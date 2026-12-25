import { readOrgBalancesInTx, type HydratedOrgBalance } from "@gateway/billing";
import type {
  OrgBillingProfileView,
  OrganizationView,
  OrgRoutingPreferencesView,
} from "@gateway/contracts";
import type { UserRole } from "@gateway/db";
import type { SQL } from "bun";
import { parseJsonField, parsePlatformSettingValue, TS_ISO_FMT } from "../http.ts";

export type DefaultOrgRateLimits = {
  readonly defaultOrgRpm: number | null;
  readonly defaultOrgTpm: number | null;
};

export type RawOrgRow = Omit<OrganizationView, "tpm_limit" | "allowed_ip_cidrs"> & {
  allowed_ip_cidrs: string[] | null;
  enforce_ip_allowlist_on_console: boolean;
  allow_member_key_creation?: boolean | null | undefined;
  rpm_limit: number | null;
  tpm_limit: string | number | null;
  is_internal?: boolean | null | undefined;
  owner_user_id?: string | null | undefined;
  owner_email?: string | null | undefined;
  owner_name?: string | null | undefined;
  referred_by_org_name?: string | null | undefined;
  referred_by_org_slug?: string | null | undefined;
};

export type RawOrgPrefRow = Omit<OrgRoutingPreferencesView, "playground_presets"> & {
  playground_presets: Record<string, unknown> | string;
};

export type OrgAuditRow = {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  actor_name: string | null;
  actor_role: UserRole | null;
  organization_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  payload: Record<string, unknown> | string;
  ip: string | null;
  created_at: string;
  cursor_ts?: string | undefined;
};

const SUPER_ADMIN_REDACTED_PAYLOAD_KEYS = new Set([
  "review_note",
  "internal_note",
  "admin_note",
  "notes",
  "note",
  "reason",
  "ip",
  "user_agent",
  "actor_email",
  "actor_user_id",
  "admin_user_id",
  "resolved_by_user_id",
  "reviewed_by_user_id",
  "reviewed_by_email",
]);

export function orgSelectColumns(alias = "o"): string {
  const prefix = alias ? `${alias}.` : "";
  return `
  ${prefix}id,
  ${prefix}name,
  ${prefix}slug,
  ${prefix}kind,
  ${prefix}settlement_currency,
  ${prefix}customer_group_id,
  ${prefix}referral_code,
  ${prefix}referred_by_org_id,
  ${prefix}min_balance_atoms::text,
  ${prefix}max_concurrency,
  ${prefix}allowed_ip_cidrs,
  ${prefix}enforce_ip_allowlist_on_console,
  ${prefix}allow_member_key_creation,
  ${prefix}rpm_limit,
  ${prefix}tpm_limit::text AS tpm_limit,
  ${prefix}is_internal,
  ${prefix}disabled,
  to_char(${prefix}created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;
}

export function parseNullablePositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return raw;
  if (typeof raw === "string" && /^[1-9][0-9]*$/.test(raw.trim())) {
    const num = Number(raw.trim());
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  }
  return null;
}

export async function loadDefaultOrgRateLimits(sql: SQL): Promise<DefaultOrgRateLimits> {
  const rows = await sql<{ key: string; value: unknown }[]>`
    SELECT key, value
    FROM public.platform_settings
    WHERE key IN ('default_org_rpm', 'default_org_tpm')
  `;
  const byKey = new Map(rows.map((r) => [r.key, parsePlatformSettingValue(r.value)]));
  return {
    defaultOrgRpm: parseNullablePositiveInt(byKey.get("default_org_rpm")),
    defaultOrgTpm: parseNullablePositiveInt(byKey.get("default_org_tpm")),
  };
}

export function computeEffectiveOrgLimit(
  orgLimit: number | null | undefined,
  globalDefault: number | null,
): number | null {
  if (orgLimit === 0) return 0;
  if (orgLimit !== null && orgLimit !== undefined) return orgLimit;
  return globalDefault;
}

export function mapOrgRow(
  row: RawOrgRow,
  options?: {
    readonly defaults?: DefaultOrgRateLimits | undefined;
    readonly includeOwner?: boolean | undefined;
  },
): OrganizationView {
  const cidrs = Array.isArray(row.allowed_ip_cidrs) ? row.allowed_ip_cidrs : [];
  const tpmLimit =
    row.tpm_limit !== null && row.tpm_limit !== undefined ? Number(row.tpm_limit) : null;
  const defaults = options?.defaults;
  const includeOwner =
    options?.includeOwner === true ||
    row.owner_user_id !== undefined ||
    row.owner_email !== undefined ||
    row.owner_name !== undefined;

  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    kind: row.kind,
    settlement_currency: row.settlement_currency,
    customer_group_id: row.customer_group_id ?? null,
    referral_code: row.referral_code,
    referred_by_org_id: row.referred_by_org_id,
    ...(row.referred_by_org_name !== undefined
      ? { referred_by_org_name: row.referred_by_org_name }
      : {}),
    ...(row.referred_by_org_slug !== undefined
      ? { referred_by_org_slug: row.referred_by_org_slug }
      : {}),
    min_balance_atoms: row.min_balance_atoms,
    max_concurrency: row.max_concurrency,
    allowed_ip_cidrs: cidrs,
    enforce_ip_allowlist_on_console: Boolean(row.enforce_ip_allowlist_on_console),
    allow_member_key_creation: row.allow_member_key_creation !== false,
    rpm_limit: row.rpm_limit ?? null,
    tpm_limit: tpmLimit,
    is_internal: Boolean(row.is_internal),
    disabled: Boolean(row.disabled),
    created_at: row.created_at,
    ...(includeOwner
      ? {
          owner_user_id: row.owner_user_id ?? null,
          owner_email: row.owner_email ?? null,
          owner_name: row.owner_name ?? null,
        }
      : {}),
    ...(defaults
      ? {
          effective_rpm_limit: computeEffectiveOrgLimit(row.rpm_limit, defaults.defaultOrgRpm),
          effective_tpm_limit: computeEffectiveOrgLimit(tpmLimit, defaults.defaultOrgTpm),
        }
      : {}),
  };
}

export async function loadOrgBalancesMap(
  sql: SQL,
  organizationIds: readonly string[],
): Promise<Map<string, HydratedOrgBalance>> {
  if (organizationIds.length === 0) return new Map();
  const balances = await readOrgBalancesInTx(sql, organizationIds);
  return new Map(balances.map((balance) => [balance.organizationId, balance]));
}

export type AdminOrgListRow = RawOrgRow & {
  cash_atoms: string;
  balance_version: string;
  frozen_debt: boolean;
  member_count: string;
  active_allocation_count: string;
  total_allocated_atoms: string;
  cursor_created_at: string;
};

export function formatAdminOrgListItem(
  row: AdminOrgListRow,
  balance: HydratedOrgBalance | undefined,
) {
  const cashAtoms = balance ? balance.cashAtoms : BigInt(row.cash_atoms);
  const grantAtoms = balance ? balance.grantAtoms : 0n;
  const subscriptionAtoms = balance ? balance.subscriptionAtoms : 0n;
  const frozenDebt = balance ? balance.frozenDebt : Boolean(row.frozen_debt);
  const availableAtoms = balance
    ? balance.exactAvailAtoms
    : frozenDebt || cashAtoms < 0n
      ? 0n
      : cashAtoms + grantAtoms + subscriptionAtoms;
  return {
    ...mapOrgRow(row, { includeOwner: true }),
    cash_atoms: cashAtoms.toString(),
    grant_atoms: grantAtoms.toString(),
    subscription_atoms: subscriptionAtoms.toString(),
    available_atoms: availableAtoms.toString(),
    balance_version: balance ? balance.balanceVersion.toString() : row.balance_version,
    frozen_debt: frozenDebt,
    member_count: Number(row.member_count),
    active_allocation_count: Number(row.active_allocation_count),
    total_allocated_atoms: row.total_allocated_atoms,
  };
}

export function formatOrgMemberAllocationSummary(input: {
  readonly id: string | null;
  readonly currency: string | null;
  readonly allocatedAtoms: string | null;
  readonly spentAtoms: string | null;
  readonly expiresAt: string | null;
}) {
  if (!input.id || !input.currency || input.allocatedAtoms === null || input.spentAtoms === null) {
    return null;
  }
  const allocated = BigInt(input.allocatedAtoms);
  const spent = BigInt(input.spentAtoms);
  return {
    id: input.id,
    currency: input.currency,
    allocated_atoms: allocated.toString(),
    spent_atoms: spent.toString(),
    remaining_atoms: (allocated > spent ? allocated - spent : 0n).toString(),
    overspent_atoms: (spent > allocated ? spent - allocated : 0n).toString(),
    expires_at: input.expiresAt ?? null,
  };
}

export function buildOrgAuditDiffEntries(
  existing: {
    readonly name: string;
    readonly customer_group_id?: string | null | undefined;
    readonly min_balance_atoms?: string | undefined;
    readonly max_concurrency?: number | undefined;
    readonly enforce_ip_allowlist_on_console: boolean;
    readonly allow_member_key_creation: boolean;
    readonly rpm_limit?: number | null | undefined;
    readonly tpm_limit?: string | null | undefined;
    readonly disabled?: boolean | undefined;
  },
  input: {
    readonly name?: string | undefined;
    readonly customer_group_id?: string | null | undefined;
    readonly min_balance_atoms?: string | undefined;
    readonly max_concurrency?: number | undefined;
    readonly enforce_ip_allowlist_on_console?: boolean | undefined;
    readonly allow_member_key_creation?: boolean | undefined;
    readonly rpm_limit?: number | null | undefined;
    readonly tpm_limit?: number | null | undefined;
    readonly disabled?: boolean | undefined;
  },
  extra: {
    readonly existingCidrs: readonly string[];
    readonly normalizedCidrs: readonly string[] | undefined;
    readonly currencySwitchBefore?: string | undefined;
    readonly currencySwitchAfter?: string | undefined;
  },
): [string, unknown, unknown][] {
  const entries: [string, unknown, unknown][] = [];
  if (input.name !== undefined) entries.push(["name", existing.name, input.name]);
  if (extra.currencySwitchBefore !== undefined && extra.currencySwitchAfter !== undefined) {
    entries.push(["settlement_currency", extra.currencySwitchBefore, extra.currencySwitchAfter]);
  }
  if (input.customer_group_id !== undefined) {
    entries.push([
      "customer_group_id",
      existing.customer_group_id ?? null,
      input.customer_group_id,
    ]);
  }
  if (input.min_balance_atoms !== undefined) {
    entries.push(["min_balance_atoms", existing.min_balance_atoms, input.min_balance_atoms]);
  }
  if (input.max_concurrency !== undefined) {
    entries.push(["max_concurrency", existing.max_concurrency, input.max_concurrency]);
  }
  if (extra.normalizedCidrs !== undefined) {
    entries.push(["allowed_ip_cidrs", extra.existingCidrs, extra.normalizedCidrs]);
  }
  if (input.enforce_ip_allowlist_on_console !== undefined) {
    entries.push([
      "enforce_ip_allowlist_on_console",
      existing.enforce_ip_allowlist_on_console,
      input.enforce_ip_allowlist_on_console,
    ]);
  }
  if (input.allow_member_key_creation !== undefined) {
    entries.push([
      "allow_member_key_creation",
      existing.allow_member_key_creation,
      input.allow_member_key_creation,
    ]);
  }
  if (input.rpm_limit !== undefined) {
    entries.push(["rpm_limit", existing.rpm_limit ?? null, input.rpm_limit]);
  }
  if (input.tpm_limit !== undefined) {
    entries.push([
      "tpm_limit",
      existing.tpm_limit !== null && existing.tpm_limit !== undefined
        ? Number(existing.tpm_limit)
        : null,
      input.tpm_limit,
    ]);
  }
  if (input.disabled !== undefined) {
    entries.push(["disabled", existing.disabled, input.disabled]);
  }
  return entries;
}

function redactSuperAdminAuditValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSuperAdminAuditValue);
  if (typeof value === "object" && value !== null) {
    const sanitized: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (!SUPER_ADMIN_REDACTED_PAYLOAD_KEYS.has(key)) {
        sanitized[key] = redactSuperAdminAuditValue(nested);
      }
    }
    return sanitized;
  }
  return value;
}

export function redactSuperAdminAuditPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  return redactSuperAdminAuditValue(payload) as Record<string, unknown>;
}

export function formatClientOrgAuditRow(row: OrgAuditRow) {
  const parsedPayload = parseJsonField<Record<string, unknown>>(row.payload, {});
  const isPlatformOrigin = row.actor_user_id === null || row.actor_role === "SUPER_ADMIN";
  return {
    id: row.id,
    actor_user_id: isPlatformOrigin ? null : row.actor_user_id,
    actor_email: isPlatformOrigin ? null : row.actor_email,
    actor_name: isPlatformOrigin ? "Platform Administrator" : row.actor_name,
    organization_id: row.organization_id,
    action: row.action,
    target_type: row.target_type,
    target_id: row.target_id,
    payload: isPlatformOrigin ? redactSuperAdminAuditPayload(parsedPayload) : parsedPayload,
    ip: isPlatformOrigin ? null : row.ip,
    created_at: row.created_at,
  };
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function mapOrgRoutingPrefRow(row: RawOrgPrefRow): OrgRoutingPreferencesView {
  return {
    organization_id: row.organization_id,
    default_provider_sort: row.default_provider_sort,
    allowed_providers: Array.isArray(row.allowed_providers) ? row.allowed_providers : [],
    ignored_providers: Array.isArray(row.ignored_providers) ? row.ignored_providers : [],
    fallback_models: Array.isArray(row.fallback_models) ? row.fallback_models : [],
    zdr_only: Boolean(row.zdr_only),
    playground_presets: parseJsonField<Record<string, unknown>>(row.playground_presets, {}),
    updated_at: row.updated_at,
  };
}

export async function upsertOrgRoutingPreferencesInTx(
  tx: SQL,
  params: {
    readonly organizationId: string;
    readonly rawBody: Record<string, unknown>;
    readonly parsed: {
      readonly default_provider_sort: OrgRoutingPreferencesView["default_provider_sort"];
      readonly allowed_providers: string[];
      readonly ignored_providers: string[];
      readonly fallback_models: string[];
      readonly zdr_only: boolean;
      readonly playground_presets: Record<string, unknown>;
    };
  },
): Promise<{
  readonly preferences: OrgRoutingPreferencesView;
  readonly routingChanged: boolean;
}> {
  const { organizationId, rawBody, parsed } = params;
  const hasField = (key: string) => Object.hasOwn(rawBody, key) && rawBody[key] !== undefined;

  const [existing] = await tx<
    {
      default_provider_sort: OrgRoutingPreferencesView["default_provider_sort"];
      allowed_providers: string[] | null;
      ignored_providers: string[] | null;
      fallback_models: string[] | null;
      zdr_only: boolean;
      playground_presets: Record<string, unknown> | string;
    }[]
  >`
    SELECT
      default_provider_sort,
      allowed_providers,
      ignored_providers,
      fallback_models,
      zdr_only,
      playground_presets
    FROM public.org_routing_preferences
    WHERE organization_id = ${organizationId}::uuid
    FOR UPDATE
  `;

  const existingAllowed = Array.isArray(existing?.allowed_providers)
    ? existing.allowed_providers
    : [];
  const existingIgnored = Array.isArray(existing?.ignored_providers)
    ? existing.ignored_providers
    : [];
  const existingFallback = Array.isArray(existing?.fallback_models) ? existing.fallback_models : [];
  const existingPresets = existing
    ? parseJsonField<Record<string, unknown>>(existing.playground_presets, {})
    : {};

  const nextSort = hasField("default_provider_sort")
    ? parsed.default_provider_sort
    : existing
      ? existing.default_provider_sort
      : parsed.default_provider_sort;
  const nextAllowed = hasField("allowed_providers")
    ? parsed.allowed_providers
    : existing
      ? existingAllowed
      : parsed.allowed_providers;
  const nextIgnored = hasField("ignored_providers")
    ? parsed.ignored_providers
    : existing
      ? existingIgnored
      : parsed.ignored_providers;
  const nextFallback = hasField("fallback_models")
    ? parsed.fallback_models
    : existing
      ? existingFallback
      : parsed.fallback_models;
  const nextZdr = hasField("zdr_only")
    ? parsed.zdr_only
    : existing
      ? Boolean(existing.zdr_only)
      : parsed.zdr_only;
  const nextPresets = hasField("playground_presets")
    ? parsed.playground_presets
    : existing
      ? existingPresets
      : parsed.playground_presets;

  const routingChanged = existing
    ? nextSort !== existing.default_provider_sort ||
      !stringArraysEqual(nextAllowed, existingAllowed) ||
      !stringArraysEqual(nextIgnored, existingIgnored) ||
      !stringArraysEqual(nextFallback, existingFallback) ||
      nextZdr !== Boolean(existing.zdr_only)
    : nextSort !== "default" ||
      nextAllowed.length > 0 ||
      nextIgnored.length > 0 ||
      nextFallback.length > 0 ||
      nextZdr !== false;

  const [row] = routingChanged
    ? await tx<RawOrgPrefRow[]>`
        INSERT INTO public.org_routing_preferences (
          organization_id, default_provider_sort, allowed_providers, ignored_providers,
          fallback_models, zdr_only, playground_presets, updated_at
        )
        VALUES (
          ${organizationId}::uuid,
          ${nextSort},
          ${tx.array(nextAllowed, "TEXT")},
          ${tx.array(nextIgnored, "TEXT")},
          ${tx.array(nextFallback, "TEXT")},
          ${nextZdr},
          ${tx.json(nextPresets)},
          now()
        )
        ON CONFLICT (organization_id) DO UPDATE SET
          default_provider_sort = EXCLUDED.default_provider_sort,
          allowed_providers = EXCLUDED.allowed_providers,
          ignored_providers = EXCLUDED.ignored_providers,
          fallback_models = EXCLUDED.fallback_models,
          zdr_only = EXCLUDED.zdr_only,
          playground_presets = EXCLUDED.playground_presets,
          updated_at = now()
        RETURNING
          organization_id,
          default_provider_sort,
          allowed_providers,
          ignored_providers,
          fallback_models,
          zdr_only,
          playground_presets,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      `
    : await tx<RawOrgPrefRow[]>`
        INSERT INTO public.org_routing_preferences (
          organization_id, default_provider_sort, allowed_providers, ignored_providers,
          fallback_models, zdr_only, playground_presets, updated_at
        )
        VALUES (
          ${organizationId}::uuid,
          ${nextSort},
          ${tx.array(nextAllowed, "TEXT")},
          ${tx.array(nextIgnored, "TEXT")},
          ${tx.array(nextFallback, "TEXT")},
          ${nextZdr},
          ${tx.json(nextPresets)},
          COALESCE((SELECT created_at FROM public.organizations WHERE id = ${organizationId}::uuid), now())
        )
        ON CONFLICT (organization_id) DO UPDATE SET
          playground_presets = EXCLUDED.playground_presets
        RETURNING
          organization_id,
          default_provider_sort,
          allowed_providers,
          ignored_providers,
          fallback_models,
          zdr_only,
          playground_presets,
          to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
      `;

  return { preferences: mapOrgRoutingPrefRow(row!), routingChanged };
}

export async function upsertOrgBillingProfileInTx(
  tx: SQL,
  organizationId: string,
  input: {
    readonly legal_name: string;
    readonly tax_id?: string | null | undefined;
    readonly billing_email?: string | null | undefined;
    readonly address_line1?: string | null | undefined;
    readonly city?: string | null | undefined;
    readonly country?: string | null | undefined;
  },
): Promise<OrgBillingProfileView> {
  const [row] = await tx<OrgBillingProfileView[]>`
    INSERT INTO public.org_billing_profiles (
      organization_id, legal_name, tax_id, billing_email, address_line1, city, country, updated_at
    )
    VALUES (
      ${organizationId}::uuid,
      ${input.legal_name},
      ${input.tax_id ?? null},
      ${input.billing_email ?? null},
      ${input.address_line1 ?? null},
      ${input.city ?? null},
      ${input.country ?? null},
      now()
    )
    ON CONFLICT (organization_id) DO UPDATE SET
      legal_name = EXCLUDED.legal_name,
      tax_id = EXCLUDED.tax_id,
      billing_email = EXCLUDED.billing_email,
      address_line1 = EXCLUDED.address_line1,
      city = EXCLUDED.city,
      country = EXCLUDED.country,
      updated_at = now()
    RETURNING
      organization_id,
      legal_name,
      tax_id,
      billing_email,
      address_line1,
      city,
      country,
      to_char(updated_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS updated_at
  `;
  return row!;
}
