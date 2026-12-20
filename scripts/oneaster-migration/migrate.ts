import process from "node:process";
import { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import { createCatalogRepository, createLedgerEngine } from "@gateway/ledger";
import {
  clampNonNegativeQuota,
  classifyOneAsterChannel,
  deterministicUuid,
  quotaToPointsAtoms,
} from "./lib.ts";
import {
  migrateAccountsAndKeys,
  type SourceTeam,
  type SourceTeamKey,
  type SourceTeamMember,
  type SourceToken,
  type SourceUser,
} from "./accounts.ts";
import {
  migrateCatalogAndPricing,
  planActiveModels,
  type SourceChannel,
  type SourceModel,
} from "./catalog.ts";
import { migrateRequestHistoryAndRollups } from "./history.ts";

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const allowBalanceDrift = process.argv.includes("--allow-balance-drift");
  const src = new SQL(requiredEnv("SOURCE_ONEASTER_DATABASE_URL"), { max: 4 });
  const ledgerDb = new SQL(requiredEnv("MIGRATION_DATABASE_URL"), { max: 8 });
  const consoleDb = new SQL(requiredEnv("MIGRATION_CONSOLE_DATABASE_URL"), { max: 8 });
  const encryptionKey = requiredEnv("ENCRYPTION_KEY");
  const keyPepper = requiredEnv("KEY_PEPPER");
  const catalog = createCatalogRepository(ledgerDb);
  const ledger = createLedgerEngine(ledgerDb);

  try {
    const [
      allUsers,
      shadowRows,
      allTeams,
      allTeamMembers,
      allTokens,
      allTeamKeys,
      allChannels,
      allModels,
      billingExprOption,
    ] = await Promise.all([
      src<SourceUser[]>`
        SELECT id::int, username, password, display_name, role::int, status::int,
               quota::text, used_quota::text, created_at::text, deleted_at,
               EXISTS (SELECT 1 FROM public.logs l WHERE l.user_id = users.id AND l.type = 2) AS has_usage_history
        FROM public.users ORDER BY id
      `,
      src<{ user_id: number }[]>`SELECT user_id::int FROM public.oneaster_team_billing_accounts`,
      src<SourceTeam[]>`
        SELECT id::text, name, status, billing_user_id::int, created_at
        FROM public.oneaster_teams ORDER BY created_at
      `,
      src<SourceTeamMember[]>`
        SELECT id::text, team_id::text, login_user_id::int, role, status, billing_user_id::int, created_at
        FROM public.oneaster_team_members ORDER BY created_at
      `,
      src<SourceToken[]>`
        SELECT id::int, user_id::int, key, status::int, name,
               created_time::text, expired_time::text, remain_quota::text,
               unlimited_quota, model_limits_enabled, model_limits,
               used_quota::text, deleted_at
        FROM public.tokens ORDER BY id
      `,
      src<SourceTeamKey[]>`
        SELECT id::text, team_id::text, member_id::text, login_user_id::int,
               secret_hash, name, models, expires_at::text, status, created_at, revoked_at
        FROM public.oneaster_team_keys ORDER BY created_at
      `,
      src<SourceChannel[]>`
        SELECT id::int, type::int, key, status::int, name, weight::int,
               base_url, models, model_mapping, priority::int, setting, settings
        FROM public.channels ORDER BY id
      `,
      src<SourceModel[]>`
        SELECT id::int, model_name, description, status::int, tags
        FROM public.models ORDER BY id
      `,
      src<{ value: string }[]>`
        SELECT value FROM public.options WHERE key = 'billing_setting.billing_expr' LIMIT 1
      `,
    ]);

    const billingExprMap = JSON.parse(billingExprOption[0]?.value ?? "{}") as Record<
      string,
      string
    >;
    const userById = new Map(allUsers.map((u) => [u.id, u]));
    const shadowUserIds = new Set(shadowRows.map((s) => s.user_id));
    const humanUsers = allUsers.filter((u) => !shadowUserIds.has(u.id));
    const classifiedChannels = allChannels.map((ch) => ({
      source: ch,
      classified: classifyOneAsterChannel(ch),
    }));
    const activeModels = planActiveModels(classifiedChannels, billingExprMap);
    const activeImageCount = [...activeModels.values()].filter(
      ({ card }) => card.rates.images || card.rates.image_output_tokens,
    ).length;

    const negativeQuotaUsers = allUsers.filter((u) => BigInt(u.quota) < 0n).length;
    const totalPersonalQuota = humanUsers.reduce(
      (acc, u) => acc + clampNonNegativeQuota(u.quota),
      0n,
    );
    const totalTeamPoolQuota = allTeams.reduce(
      (acc, t) => acc + clampNonNegativeQuota(userById.get(t.billing_user_id)?.quota),
      0n,
    );
    const totalTeamMemberQuota = allTeamMembers.reduce(
      (acc, m) => acc + clampNonNegativeQuota(userById.get(m.billing_user_id)?.quota),
      0n,
    );

    if (dryRun) {
      console.log(
        JSON.stringify(
          {
            mode: "dry-run",
            human_users: humanUsers.length,
            shadow_users_excluded: shadowUserIds.size,
            teams: allTeams.length,
            team_members: allTeamMembers.length,
            personal_tokens: allTokens.length,
            team_keys: allTeamKeys.length,
            channels_total: allChannels.length,
            channels_active: classifiedChannels.filter((c) => c.classified.active).length,
            models_total: allModels.length,
            active_text_models: activeModels.size - activeImageCount,
            active_image_models: activeImageCount,
            clamped_negative_quotas: negativeQuotaUsers,
            total_opening_points: (
              Number(totalPersonalQuota + totalTeamPoolQuota + totalTeamMemberQuota) / 10_000
            ).toFixed(4),
          },
          null,
          2,
        ),
      );
      return;
    }

    await catalog.createFxRateVersion({
      id: deterministicUuid("fx:USD:POINTS:100"),
      base_currency: "USD",
      quote_currency: SERVICE_POINTS,
      rate_numerator: "100",
      rate_denominator: "1",
    });

    const accounts = await migrateAccountsAndKeys({
      consoleDb,
      ledgerDb,
      catalog,
      ledger,
      keyPepper,
      allowBalanceDrift,
      humanUsers,
      userById,
      allTeams,
      allTeamMembers,
      allTokens,
      allTeamKeys,
    });

    const catalogResult = await migrateCatalogAndPricing({
      consoleDb,
      ledgerDb,
      catalog,
      ledger,
      encryptionKey,
      classifiedChannels,
      allModels,
      activeModels,
    });

    const history = await migrateRequestHistoryAndRollups({
      src,
      ledgerDb,
      consoleDb,
      teamBaByTeamId: accounts.teamBaByTeamId,
      personalBaBySourceUserId: accounts.personalBaBySourceUserId,
      personalOrgBySourceUserId: accounts.personalOrgBySourceUserId,
      personalKeyIdByTokenId: accounts.personalKeyIdByTokenId,
      channelUuidBySourceId: catalogResult.channelUuidBySourceId,
      channelNameBySourceId: catalogResult.channelNameBySourceId,
    });

    await ledgerDb`
      UPDATE public.config_epoch SET version = version + 1, updated_at = now() WHERE id = 1
    `;

    const conservation = await ledger.auditConservation();
    const [walletTotals] = await ledgerDb<
      {
        total_points_atoms: string;
        opening_points_atoms: string;
        wallet_count: string;
        active_allocations: string;
      }[]
    >`
      SELECT
        COALESCE(sum(available_atoms), 0)::text AS total_points_atoms,
        (
          SELECT COALESCE(sum(l.issued_atoms - l.adjusted_atoms), 0)::text
          FROM public.wallet_lots l
          JOIN public.wallets w ON w.id = l.wallet_id
          WHERE w.currency = ${SERVICE_POINTS}
        ) AS opening_points_atoms,
        count(*)::text AS wallet_count,
        (SELECT count(*)::text FROM public.enterprise_allocations WHERE revoked_at IS NULL) AS active_allocations
      FROM public.wallets WHERE currency = ${SERVICE_POINTS}
    `;
    const [supplierTotals] = await ledgerDb<{ total_usd_atoms: string }[]>`
      SELECT COALESCE(sum(c.balance_atoms), 0)::text AS total_usd_atoms
      FROM public.supplier_root_balances r
      LEFT JOIN public.supplier_cells c
        ON c.account_id = r.account_id AND c.currency = r.currency
      WHERE r.currency = 'USD'
    `;
    const [rollupSummary] = await consoleDb<{ reqs: string; points_atoms: string }[]>`
      SELECT
        COALESCE(sum(request_count), 0)::text AS reqs,
        COALESCE(sum(customer_atoms), 0)::text AS points_atoms
      FROM public.usage_daily_rollups
    `;

    const expectedOpeningPointsAtoms = quotaToPointsAtoms(
      totalPersonalQuota + totalTeamPoolQuota + totalTeamMemberQuota,
    );
    const actualOpeningPointsAtoms = BigInt(walletTotals?.opening_points_atoms ?? "0");
    const openingPointsDriftAtoms = actualOpeningPointsAtoms - expectedOpeningPointsAtoms;
    if (openingPointsDriftAtoms !== 0n && !allowBalanceDrift) {
      throw new Error(
        `Opening points grant mismatch: expected ${expectedOpeningPointsAtoms}, got ${actualOpeningPointsAtoms}`,
      );
    }

    if (!conservation.ok) {
      throw new Error(`Conservation audit failed: ${JSON.stringify(conservation)}`);
    }

    console.log(
      JSON.stringify(
        {
          status: "ok",
          users_migrated: accounts.usersMigrated,
          admin_logins: accounts.adminLogins,
          teams_migrated: allTeams.length,
          team_members_migrated: allTeamMembers.length,
          personal_keys_migrated: accounts.personalKeyIdByTokenId.size,
          team_keys_migrated: accounts.teamKeysMigrated,
          upstream_accounts: catalogResult.upstreamAccountsCount,
          supplier_total_usd_atoms: supplierTotals?.total_usd_atoms,
          channels_migrated: allChannels.length,
          channels_active: classifiedChannels.filter((c) => c.classified.active).length,
          models_migrated: catalogResult.modelsMigrated,
          active_text_models: activeModels.size - activeImageCount,
          active_image_models: activeImageCount,
          routes_migrated: catalogResult.routesMigrated,
          request_logs_migrated: history.requestLogsMigrated,
          usage_events_migrated: history.usageEventsMigrated,
          usage_events_inserted: history.usageEventsInserted,
          skipped_balance_credits: accounts.skippedBalanceCredits,
          clamped_negative_quotas: negativeQuotaUsers,
          daily_rollup_requests: rollupSummary?.reqs,
          daily_rollup_points_atoms: rollupSummary?.points_atoms,
          wallets_count: walletTotals?.wallet_count,
          active_enterprise_allocations: walletTotals?.active_allocations,
          total_points_atoms: walletTotals?.total_points_atoms,
          opening_points_atoms: actualOpeningPointsAtoms.toString(),
          expected_points_atoms: expectedOpeningPointsAtoms.toString(),
          opening_points_drift_atoms: openingPointsDriftAtoms.toString(),
          conservation,
        },
        null,
        2,
      ),
    );
  } finally {
    await Promise.allSettled([src.close(), ledgerDb.close(), consoleDb.close()]);
  }
}

await main();
