import { type ReservedSQL, SQL } from "bun";
import { SCHEMA_VERSION } from "./migrate.ts";

export type DbProfile = "gateway" | "console" | "worker" | "migration";

export type DbPoolProfileConfig = {
  readonly max: number;
  readonly statementTimeoutMs: number;
  readonly idleInTransactionSessionTimeoutMs: number;
  readonly lockTimeoutMs: number;
  readonly applicationName: string;
};

export const DB_POOL_PROFILES: Record<DbProfile, DbPoolProfileConfig> = {
  gateway: {
    max: 12,
    statementTimeoutMs: 3_000,
    idleInTransactionSessionTimeoutMs: 10_000,
    lockTimeoutMs: 5_000,
    applicationName: "stg-gateway",
  },
  console: {
    max: 12,
    statementTimeoutMs: 15_000,
    idleInTransactionSessionTimeoutMs: 10_000,
    lockTimeoutMs: 5_000,
    applicationName: "stg-console",
  },
  worker: {
    max: 4,
    statementTimeoutMs: 30_000,
    idleInTransactionSessionTimeoutMs: 10_000,
    lockTimeoutMs: 5_000,
    applicationName: "stg-worker",
  },
  migration: {
    max: 2,
    statementTimeoutMs: 900_000,
    idleInTransactionSessionTimeoutMs: 60_000,
    lockTimeoutMs: 15_000,
    applicationName: "stg-migration",
  },
};

export type CreateDbPoolOverrides = {
  max?: number | undefined;
  statementTimeoutMs?: number | undefined;
  idleInTransactionSessionTimeoutMs?: number | undefined;
  lockTimeoutMs?: number | undefined;
  applicationName?: string | undefined;
};

export type DbReadinessResult = {
  ok: boolean;
  schemaVersion: number | null;
  currentMonthPartitionReady: boolean;
  nextMonthPartitionReady: boolean;
  error?: string | undefined;
};

const databaseNames = new WeakMap<SQL, string>();

export function getExpectedDatabaseName(db: SQL): string | undefined {
  return databaseNames.get(db);
}

export function createDbPool(
  url: string,
  profile: DbProfile,
  overrides?: CreateDbPoolOverrides,
): SQL {
  const parsed = new URL(url);
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error("PostgreSQL connection URL must use postgres:// or postgresql://");
  }
  const databaseName = decodeURIComponent(parsed.pathname.slice(1));
  if (!databaseName) {
    throw new Error("An explicit PostgreSQL database name is required");
  }
  const defaults = DB_POOL_PROFILES[profile];
  const max = overrides?.max ?? defaults.max;
  const statementTimeoutMs = overrides?.statementTimeoutMs ?? defaults.statementTimeoutMs;
  const idleInTxMs =
    overrides?.idleInTransactionSessionTimeoutMs ?? defaults.idleInTransactionSessionTimeoutMs;
  const lockTimeoutMs = overrides?.lockTimeoutMs ?? defaults.lockTimeoutMs;
  const applicationName = overrides?.applicationName ?? defaults.applicationName;

  if (!Number.isInteger(max) || max < 1) {
    throw new RangeError("Pool max connections must be a positive integer");
  }

  const db = new SQL(url, {
    max,
    connectionTimeout: 5,
    idleTimeout: 30,
    maxLifetime: 1800,
    connection: {
      statement_timeout: statementTimeoutMs,
      idle_in_transaction_session_timeout: idleInTxMs,
      lock_timeout: lockTimeoutMs,
      application_name: applicationName,
    },
  });
  databaseNames.set(db, databaseName);
  return db;
}

export async function checkDbReadiness(db: SQL): Promise<DbReadinessResult> {
  try {
    const [row] = await db<
      {
        schema_version: number | null;
        current_ready: boolean;
        next_ready: boolean;
      }[]
    >`
      WITH current_utc AS (
        SELECT date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date AS cur_month
      )
      SELECT
        CASE
          WHEN to_regclass('public.schema_migrations') IS NULL THEN NULL::integer
          ELSE (SELECT max(version)::integer FROM public.schema_migrations)
        END AS schema_version,
        (
          EXISTS (
            SELECT 1
            FROM pg_catalog.pg_inherits i
            CROSS JOIN current_utc u
            WHERE i.inhparent = to_regclass('public.usage_charges')
              AND i.inhrelid = to_regclass('public.usage_charges_' || to_char(u.cur_month, 'YYYYMM'))
          )
          AND EXISTS (
            SELECT 1
            FROM pg_catalog.pg_inherits i
            CROSS JOIN current_utc u
            WHERE i.inhparent = to_regclass('public.inference_request_logs')
              AND i.inhrelid = to_regclass('public.inference_request_logs_' || to_char(u.cur_month, 'YYYYMM'))
          )
        ) AS current_ready,
        (
          EXISTS (
            SELECT 1
            FROM pg_catalog.pg_inherits i
            CROSS JOIN current_utc u
            WHERE i.inhparent = to_regclass('public.usage_charges')
              AND i.inhrelid = to_regclass(
                'public.usage_charges_' || to_char((u.cur_month + INTERVAL '1 month')::date, 'YYYYMM')
              )
          )
          AND EXISTS (
            SELECT 1
            FROM pg_catalog.pg_inherits i
            CROSS JOIN current_utc u
            WHERE i.inhparent = to_regclass('public.inference_request_logs')
              AND i.inhrelid = to_regclass(
                'public.inference_request_logs_' || to_char((u.cur_month + INTERVAL '1 month')::date, 'YYYYMM')
              )
          )
        ) AS next_ready
    `;
    const schemaVersion = row?.schema_version ?? null;
    const currentMonthPartitionReady = row?.current_ready === true;
    const nextMonthPartitionReady = row?.next_ready === true;
    const ok =
      schemaVersion === SCHEMA_VERSION && currentMonthPartitionReady && nextMonthPartitionReady;
    return {
      ok,
      schemaVersion,
      currentMonthPartitionReady,
      nextMonthPartitionReady,
    };
  } catch (error) {
    return {
      ok: false,
      schemaVersion: null,
      currentMonthPartitionReady: false,
      nextMonthPartitionReady: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function tryAdvisorySessionLock(
  db: SQL | ReservedSQL,
  lockKey: number | bigint,
): Promise<boolean> {
  const key = BigInt(lockKey).toString();
  const [row] = await db<{ locked: boolean }[]>`
    SELECT pg_try_advisory_lock(${key}::bigint) AS locked
  `;
  return row?.locked === true;
}

export async function releaseAdvisorySessionLock(
  db: SQL | ReservedSQL,
  lockKey: number | bigint,
): Promise<boolean> {
  const key = BigInt(lockKey).toString();
  const [row] = await db<{ unlocked: boolean }[]>`
    SELECT pg_advisory_unlock(${key}::bigint) AS unlocked
  `;
  return row?.unlocked === true;
}
