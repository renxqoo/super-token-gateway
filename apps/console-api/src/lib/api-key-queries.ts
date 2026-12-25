import { computeSpendWindowKey } from "@gateway/billing";
import type { ApiKeyView } from "@gateway/contracts";
import type { SQL } from "bun";
import { TS_ISO_FMT, TS_ISO_US_FMT, type SqlUpdateBuilder } from "../http.ts";

export type ExistingApiKeyRow = {
  id: string;
  organization_id?: string | undefined;
  created_by_user_id: string | null;
  member_user_id: string | null;
  name: string;
  key_hash: string;
  enabled: boolean;
  disabled_by_admin: boolean;
  disabled_by_platform_admin?: boolean | undefined;
  revoked_at: string | null;
  allowed_models: string[] | null;
  allowed_ip_cidrs: string[] | null;
  tags: string[] | null;
  rpm_limit: number | null;
  tpm_limit: string | null;
  max_concurrency: number | null;
  spend_limit_atoms: string | null;
  spend_limit_window: ApiKeyView["spend_limit_window"];
  expires_at: string | null;
};

export type RawApiKeyRow = {
  id: string;
  organization_id: string;
  organization_name?: string | null | undefined;
  organization_slug?: string | null | undefined;
  organization_currency?: string | null | undefined;
  organization_kind?: "PERSONAL" | "TEAM" | null | undefined;
  organization_is_internal?: boolean | null | undefined;
  created_by_user_id: string | null;
  member_user_id: string | null;
  name: string;
  key_prefix: string;
  allowed_models: string[] | null;
  allowed_ip_cidrs: string[] | null;
  tags: string[] | null;
  rpm_limit: number | null;
  tpm_limit: string | number | null;
  max_concurrency: number | null;
  spend_limit_atoms: string | null;
  spend_limit_window: ApiKeyView["spend_limit_window"];
  current_spend_atoms?: string | null | undefined;
  total_spend_atoms?: string | null | undefined;
  current_spend_window_key?: string | null | undefined;
  enabled: boolean;
  disabled_by_admin?: boolean | null | undefined;
  disabled_by_platform_admin?: boolean | null | undefined;
  revoked_at: string | null;
  expires_at: string | null;
  last_used_at: string | null;
  created_at: string;
  cursor_created_at?: string | undefined;
};

export type MappedClientApiKey = ApiKeyView & {
  disabled_by_platform_admin: boolean;
};

export type MappedAdminApiKey = MappedClientApiKey & {
  organization_name: string | null;
  organization_slug: string | null;
  organization_currency: string | null;
  organization_kind: "PERSONAL" | "TEAM" | null;
  organization_is_internal: boolean;
};

export function apiKeySelectColumns(alias = ""): string {
  const p = alias ? `${alias}.` : "";
  return `
  ${p}id,
  ${p}organization_id,
  ${p}created_by_user_id,
  ${p}member_user_id,
  ${p}name,
  ${p}key_prefix,
  ${p}allowed_models,
  ${p}allowed_ip_cidrs,
  ${p}tags,
  ${p}rpm_limit,
  ${p}tpm_limit::text AS tpm_limit,
  ${p}max_concurrency,
  ${p}spend_limit_atoms::text AS spend_limit_atoms,
  ${p}spend_limit_window,
  ${p}enabled,
  ${p}disabled_by_admin,
  ${p}disabled_by_platform_admin,
  to_char(${p}revoked_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS revoked_at,
  to_char(${p}expires_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS expires_at,
  to_char(${p}last_used_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS last_used_at,
  to_char(${p}created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at
`;
}

export const ADMIN_API_KEY_RETURNING = `
  ${apiKeySelectColumns("k")},
  o.name AS organization_name,
  o.slug AS organization_slug,
  o.settlement_currency AS organization_currency,
  o.kind AS organization_kind,
  o.is_internal AS organization_is_internal
`;

export function mapApiKeyRow(row: RawApiKeyRow | Record<string, unknown>): MappedClientApiKey {
  const r = row as Record<string, unknown>;
  const rawTpm = r.tpm_limit;
  const spendLimitAtoms =
    r.spend_limit_atoms !== null && r.spend_limit_atoms !== undefined
      ? String(r.spend_limit_atoms)
      : null;
  const spendLimitWindow =
    spendLimitAtoms === null
      ? null
      : ((r.spend_limit_window as ApiKeyView["spend_limit_window"]) ?? null);

  return {
    id: String(r.id),
    organization_id: String(r.organization_id),
    created_by_user_id: r.created_by_user_id ? String(r.created_by_user_id) : null,
    member_user_id: r.member_user_id ? String(r.member_user_id) : null,
    name: String(r.name),
    key_prefix: String(r.key_prefix),
    allowed_models: Array.isArray(r.allowed_models)
      ? r.allowed_models.map((item) => String(item))
      : null,
    allowed_ip_cidrs: Array.isArray(r.allowed_ip_cidrs)
      ? r.allowed_ip_cidrs.map((item) => String(item))
      : [],
    tags: Array.isArray(r.tags) ? r.tags.map((item) => String(item)) : [],
    rpm_limit: typeof r.rpm_limit === "number" ? r.rpm_limit : null,
    tpm_limit: rawTpm !== null && rawTpm !== undefined ? Number(rawTpm) : null,
    max_concurrency: typeof r.max_concurrency === "number" ? r.max_concurrency : null,
    spend_limit_atoms: spendLimitAtoms,
    spend_limit_window: spendLimitWindow,
    ...(r.current_spend_atoms !== undefined
      ? { current_spend_atoms: String(r.current_spend_atoms ?? "0") }
      : {}),
    ...(r.total_spend_atoms !== undefined
      ? { total_spend_atoms: String(r.total_spend_atoms ?? "0") }
      : {}),
    ...(r.current_spend_window_key !== undefined
      ? {
          current_spend_window_key:
            spendLimitAtoms === null
              ? null
              : r.current_spend_window_key
                ? String(r.current_spend_window_key)
                : null,
        }
      : {}),
    enabled: Boolean(r.enabled),
    disabled_by_admin: Boolean(r.disabled_by_admin),
    disabled_by_platform_admin: Boolean(r.disabled_by_platform_admin),
    revoked_at: r.revoked_at ? String(r.revoked_at) : null,
    expires_at: r.expires_at ? String(r.expires_at) : null,
    last_used_at: r.last_used_at ? String(r.last_used_at) : null,
    created_at: String(r.created_at),
  };
}

export function mapAdminApiKeyRow(row: RawApiKeyRow): MappedAdminApiKey {
  const base = mapApiKeyRow(row);
  return {
    ...base,
    organization_name: row.organization_name ?? null,
    organization_slug: row.organization_slug ?? null,
    organization_currency: row.organization_currency ?? null,
    organization_kind: row.organization_kind ?? null,
    organization_is_internal: Boolean(row.organization_is_internal),
  };
}

export async function listApiKeysWithSpend(
  db: SQL,
  params: {
    readonly organizationId?: string | null | undefined;
    readonly memberUserId?: string | null | undefined;
    readonly includeInternal?: boolean | undefined;
    readonly enabled?: boolean | null | undefined;
    readonly searchPattern?: string | null | undefined;
    readonly beforeCreatedAt?: string | null | undefined;
    readonly beforeId?: string | null | undefined;
    readonly limit?: number | null | undefined;
    readonly nowMs?: number | undefined;
  },
): Promise<RawApiKeyRow[]> {
  const nowMs = params.nowMs ?? Date.now();
  const dailyKey = computeSpendWindowKey("DAILY", nowMs);
  const monthlyKey = computeSpendWindowKey("MONTHLY", nowMs);
  const sqlParams: unknown[] = [];
  const addParam = (value: unknown): string => {
    sqlParams.push(value);
    return `$${sqlParams.length}`;
  };

  const whereClauses: string[] = [];
  if (params.organizationId) {
    whereClauses.push(`k.organization_id = ${addParam(params.organizationId)}::uuid`);
  }
  if (params.memberUserId) {
    whereClauses.push(`k.member_user_id = ${addParam(params.memberUserId)}::uuid`);
  }
  if (params.includeInternal === false) {
    whereClauses.push("coalesce(o.is_internal, false) = false");
  }
  if (params.enabled !== null && params.enabled !== undefined) {
    whereClauses.push(`k.enabled = ${addParam(params.enabled)}::boolean`);
  }
  if (params.searchPattern) {
    const patternParam = `${addParam(params.searchPattern)}::text`;
    whereClauses.push(
      `(lower(k.name) LIKE ${patternParam} OR lower(k.key_prefix) LIKE ${patternParam} OR lower(coalesce(o.name, '')) LIKE ${patternParam} OR lower(coalesce(o.slug, '')) LIKE ${patternParam})`,
    );
  }
  if (params.beforeCreatedAt && params.beforeId) {
    const beforeTsParam = addParam(params.beforeCreatedAt);
    const beforeIdParam = addParam(params.beforeId);
    whereClauses.push(
      `(k.created_at, k.id) < (${beforeTsParam}::timestamptz, ${beforeIdParam}::uuid)`,
    );
  }

  const dailyParam = addParam(dailyKey);
  const monthlyParam = addParam(monthlyKey);
  const limitClause =
    params.limit !== null && params.limit !== undefined ? `LIMIT ${addParam(params.limit)}` : "";
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

  return db.unsafe<RawApiKeyRow[]>(
    `WITH paged AS (
       SELECT
         ${apiKeySelectColumns("k")},
         o.name AS organization_name,
         o.slug AS organization_slug,
         o.settlement_currency AS organization_currency,
         o.kind AS organization_kind,
         o.is_internal AS organization_is_internal,
         to_char(k.created_at AT TIME ZONE 'UTC', '${TS_ISO_US_FMT}') AS cursor_created_at,
         k.created_at AS raw_created_at
       FROM public.api_keys k
       LEFT JOIN public.organizations o ON o.id = k.organization_id
       ${whereSql}
       ORDER BY k.created_at DESC, k.id DESC
       ${limitClause}
     ),
     usage_agg AS (
       SELECT
         r.api_key_id,
         GREATEST(coalesce(sum(r.customer_cost_atoms - r.refunded_atoms), 0), 0)::bigint AS total_spend_atoms
       FROM public.usage_daily_rollups r
       WHERE r.organization_id IN (SELECT DISTINCT organization_id FROM paged)
         AND r.api_key_id IN (SELECT id FROM paged)
         AND r.api_key_id <> '00000000-0000-0000-0000-000000000000'::uuid
       GROUP BY r.api_key_id
     )
     SELECT
       p.id,
       p.organization_id,
       p.organization_name,
       p.organization_slug,
       p.organization_currency,
       p.organization_kind,
       p.organization_is_internal,
       p.created_by_user_id,
       p.member_user_id,
       p.name,
       p.key_prefix,
       p.allowed_models,
       p.allowed_ip_cidrs,
       p.tags,
       p.rpm_limit,
       p.tpm_limit,
       p.max_concurrency,
       p.spend_limit_atoms,
       p.spend_limit_window,
       GREATEST(
         coalesce(bl.spent_atoms, 0),
         coalesce(u.total_spend_atoms, 0),
         coalesce(b.spent_atoms, 0)
       )::text AS total_spend_atoms,
       CASE
         WHEN p.spend_limit_atoms IS NOT NULL AND p.spend_limit_window IS NOT NULL
           THEN coalesce(b.spent_atoms, 0)
         ELSE GREATEST(coalesce(bl.spent_atoms, 0), coalesce(u.total_spend_atoms, 0))
       END::text AS current_spend_atoms,
       CASE
         WHEN p.spend_limit_atoms IS NULL THEN NULL
         WHEN p.spend_limit_window = 'DAILY' THEN ${dailyParam}::text
         WHEN p.spend_limit_window = 'MONTHLY' THEN ${monthlyParam}::text
         WHEN p.spend_limit_window = 'LIFETIME' THEN 'LIFETIME'::text
         ELSE NULL
       END AS current_spend_window_key,
       p.enabled,
       p.disabled_by_admin,
       p.disabled_by_platform_admin,
       p.revoked_at,
       p.expires_at,
       p.last_used_at,
       p.created_at,
       p.cursor_created_at
     FROM paged p
     LEFT JOIN public.api_key_spend_buckets b
       ON b.api_key_id = p.id
       AND p.spend_limit_atoms IS NOT NULL
       AND b.window_key = CASE p.spend_limit_window
         WHEN 'DAILY' THEN ${dailyParam}::text
         WHEN 'MONTHLY' THEN ${monthlyParam}::text
         WHEN 'LIFETIME' THEN 'LIFETIME'::text
         ELSE NULL
       END
     LEFT JOIN public.api_key_spend_buckets bl
       ON bl.api_key_id = p.id
       AND bl.window_key = 'LIFETIME'
     LEFT JOIN usage_agg u ON u.api_key_id = p.id
     ORDER BY p.raw_created_at DESC, p.id DESC`,
    sqlParams,
  );
}

export function resolveSpendLimitPatch(
  existing: Pick<ExistingApiKeyRow, "spend_limit_atoms" | "spend_limit_window">,
  input: {
    readonly spend_limit_atoms?: string | null | undefined;
    readonly spend_limit_window?: ApiKeyView["spend_limit_window"] | undefined;
  },
): {
  readonly nextSpendAtoms: string | null;
  readonly nextSpendWindow: ApiKeyView["spend_limit_window"];
  readonly shouldWriteSpendWindow: boolean;
  readonly missingWindow: boolean;
} {
  const nextSpendAtoms =
    input.spend_limit_atoms !== undefined ? input.spend_limit_atoms : existing.spend_limit_atoms;
  const nextSpendWindow: ApiKeyView["spend_limit_window"] =
    nextSpendAtoms === null
      ? null
      : input.spend_limit_window !== undefined
        ? input.spend_limit_window
        : existing.spend_limit_window;
  const shouldWriteSpendWindow =
    input.spend_limit_window !== undefined ||
    (input.spend_limit_atoms === null && existing.spend_limit_window !== null);
  return {
    nextSpendAtoms,
    nextSpendWindow,
    shouldWriteSpendWindow,
    missingWindow: nextSpendAtoms !== null && !nextSpendWindow,
  };
}

export function buildApiKeyDiffEntries(
  existing: ExistingApiKeyRow,
  input: {
    readonly name?: string | undefined;
    readonly member_user_id?: string | null | undefined;
    readonly allowed_models?: string[] | null | undefined;
    readonly tags?: string[] | undefined;
    readonly rpm_limit?: number | null | undefined;
    readonly tpm_limit?: number | null | undefined;
    readonly max_concurrency?: number | null | undefined;
    readonly spend_limit_atoms?: string | null | undefined;
    readonly enabled?: boolean | undefined;
    readonly expires_at?: string | null | undefined;
  },
  extra: {
    readonly normalizedCidrs: string[] | undefined;
    readonly shouldWriteSpendWindow: boolean;
    readonly nextSpendWindow: ApiKeyView["spend_limit_window"];
    readonly trackDisabledByAdmin: boolean;
    readonly trackDisabledByPlatformAdmin: boolean;
  },
): [string, unknown, unknown][] {
  const diffEntries: [string, unknown, unknown][] = [];
  if (input.name !== undefined) diffEntries.push(["name", existing.name, input.name]);
  if (input.member_user_id !== undefined) {
    diffEntries.push(["member_user_id", existing.member_user_id, input.member_user_id]);
  }
  if (input.allowed_models !== undefined) {
    diffEntries.push(["allowed_models", existing.allowed_models, input.allowed_models]);
  }
  if (extra.normalizedCidrs !== undefined) {
    diffEntries.push([
      "allowed_ip_cidrs",
      Array.isArray(existing.allowed_ip_cidrs) ? existing.allowed_ip_cidrs : [],
      extra.normalizedCidrs,
    ]);
  }
  if (input.tags !== undefined) {
    diffEntries.push(["tags", Array.isArray(existing.tags) ? existing.tags : [], input.tags]);
  }
  if (input.rpm_limit !== undefined) {
    diffEntries.push(["rpm_limit", existing.rpm_limit, input.rpm_limit]);
  }
  if (input.tpm_limit !== undefined) {
    diffEntries.push([
      "tpm_limit",
      existing.tpm_limit !== null ? Number(existing.tpm_limit) : null,
      input.tpm_limit,
    ]);
  }
  if (input.max_concurrency !== undefined) {
    diffEntries.push(["max_concurrency", existing.max_concurrency, input.max_concurrency]);
  }
  if (input.spend_limit_atoms !== undefined) {
    diffEntries.push(["spend_limit_atoms", existing.spend_limit_atoms, input.spend_limit_atoms]);
  }
  if (extra.shouldWriteSpendWindow) {
    diffEntries.push(["spend_limit_window", existing.spend_limit_window, extra.nextSpendWindow]);
  }
  if (input.enabled !== undefined) {
    diffEntries.push(["enabled", existing.enabled, input.enabled]);
    if (extra.trackDisabledByAdmin) {
      diffEntries.push(["disabled_by_admin", existing.disabled_by_admin, !input.enabled]);
    }
    if (extra.trackDisabledByPlatformAdmin) {
      diffEntries.push([
        "disabled_by_platform_admin",
        Boolean(existing.disabled_by_platform_admin),
        !input.enabled,
      ]);
    }
  }
  if (input.expires_at !== undefined) {
    diffEntries.push(["expires_at", existing.expires_at, input.expires_at]);
  }
  return diffEntries;
}

export function applyCommonApiKeyPatchFields(
  update: SqlUpdateBuilder,
  input: {
    readonly name?: string | undefined;
    readonly allowed_models?: string[] | null | undefined;
    readonly tags?: string[] | undefined;
    readonly rpm_limit?: number | null | undefined;
    readonly tpm_limit?: number | null | undefined;
    readonly max_concurrency?: number | null | undefined;
    readonly spend_limit_atoms?: string | null | undefined;
    readonly expires_at?: string | null | undefined;
  },
  extra: {
    readonly normalizedCidrs: string[] | undefined;
    readonly shouldWriteSpendWindow: boolean;
    readonly nextSpendWindow: ApiKeyView["spend_limit_window"];
  },
): void {
  if (input.name !== undefined) update.set("name", input.name);
  if (input.allowed_models !== undefined) {
    update.set("allowed_models", input.allowed_models, "::text[]");
  }
  if (extra.normalizedCidrs !== undefined) {
    update.set("allowed_ip_cidrs", extra.normalizedCidrs, "::text[]");
  }
  if (input.tags !== undefined) update.set("tags", input.tags, "::text[]");
  if (input.rpm_limit !== undefined) update.set("rpm_limit", input.rpm_limit);
  if (input.tpm_limit !== undefined) {
    update.set("tpm_limit", input.tpm_limit !== null ? String(input.tpm_limit) : null, "::bigint");
  }
  if (input.max_concurrency !== undefined) {
    update.set("max_concurrency", input.max_concurrency);
  }
  if (input.spend_limit_atoms !== undefined) {
    update.set("spend_limit_atoms", input.spend_limit_atoms, "::bigint");
  }
  if (extra.shouldWriteSpendWindow) {
    update.set("spend_limit_window", extra.nextSpendWindow);
  }
  if (input.expires_at !== undefined) {
    update.set("expires_at", input.expires_at, "::timestamptz");
  }
}
