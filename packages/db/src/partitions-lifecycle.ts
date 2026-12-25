import type { SQL } from "bun";

export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function addUtcMonths(month: string, offset: number): string {
  const [yearPart, monthPart] = month.split("-");
  const date = new Date(Date.UTC(Number(yearPart), Number(monthPart) - 1 + offset, 1));
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const mon = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${mon}`;
}

function monthToPartitionName(prefix: string, month: string): string {
  return `${prefix}_${month.replace("-", "")}`;
}

function computeTableRunway(
  existing: ReadonlySet<string>,
  prefix: string,
  currentMonth: string,
): number {
  if (!existing.has(monthToPartitionName(prefix, currentMonth))) {
    return 0;
  }
  let futureMonths = 0;
  for (let offset = 1; offset <= 120; offset++) {
    const nextMonth = addUtcMonths(currentMonth, offset);
    if (!existing.has(monthToPartitionName(prefix, nextMonth))) {
      break;
    }
    futureMonths += 1;
  }
  return futureMonths;
}

async function queryCurrentUtcMonth(db: SQL): Promise<string> {
  const [row] = await db<{ current_month: string }[]>`
    SELECT to_char(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date, 'YYYY-MM') AS current_month
  `;
  const currentMonth = row?.current_month;
  if (!currentMonth || !MONTH_PATTERN.test(currentMonth)) {
    throw new Error("Failed to determine current UTC month from PostgreSQL");
  }
  return currentMonth;
}

export async function prepareUsageChargesMonth(db: SQL, month: string): Promise<boolean> {
  if (!MONTH_PATTERN.test(month)) {
    throw new Error("Expected YYYY-MM month");
  }
  const [row] = await db<{ created: boolean }[]>`
    SELECT public.prepare_usage_charges_month(${`${month}-01`}::date) AS created
  `;
  return row?.created === true;
}

export async function ensureUsageChargesPartitionRunway(
  db: SQL,
  monthsAhead = 3,
): Promise<string[]> {
  if (!Number.isInteger(monthsAhead) || monthsAhead < 0 || monthsAhead > 24) {
    throw new RangeError("monthsAhead must be an integer between 0 and 24");
  }
  const currentMonth = await queryCurrentUtcMonth(db);
  const ensured: string[] = [];
  for (let offset = 0; offset <= monthsAhead; offset++) {
    const month = addUtcMonths(currentMonth, offset);
    await prepareUsageChargesMonth(db, month);
    ensured.push(month);
  }
  return ensured;
}

export async function getPartitionRunwayMonths(db: SQL): Promise<number> {
  const currentMonth = await queryCurrentUtcMonth(db);
  const rows = await db<{ parent_name: string; child_name: string }[]>`
    SELECT
      parent.relname AS parent_name,
      child.relname AS child_name
    FROM pg_catalog.pg_inherits i
    JOIN pg_catalog.pg_class parent ON parent.oid = i.inhparent
    JOIN pg_catalog.pg_class child ON child.oid = i.inhrelid
    JOIN pg_catalog.pg_namespace pn ON pn.oid = parent.relnamespace
    JOIN pg_catalog.pg_namespace cn ON cn.oid = child.relnamespace
    WHERE pn.nspname = 'public'
      AND cn.nspname = 'public'
      AND (
        (parent.relname = 'usage_charges' AND child.relname ~ '^usage_charges_[0-9]{6}$')
        OR (
          parent.relname = 'inference_request_logs'
          AND child.relname ~ '^inference_request_logs_[0-9]{6}$'
        )
      )
  `;
  const usagePartitions = new Set<string>();
  const logPartitions = new Set<string>();
  for (const row of rows) {
    if (row.parent_name === "usage_charges") {
      usagePartitions.add(row.child_name);
    } else if (row.parent_name === "inference_request_logs") {
      logPartitions.add(row.child_name);
    }
  }
  const usageRunway = computeTableRunway(usagePartitions, "usage_charges", currentMonth);
  const logRunway = computeTableRunway(logPartitions, "inference_request_logs", currentMonth);
  return Math.min(usageRunway, logRunway);
}

export async function prepareInferenceRequestLogsMonth(db: SQL, month: string): Promise<boolean> {
  if (!MONTH_PATTERN.test(month)) {
    throw new Error("Expected YYYY-MM month");
  }
  const [row] = await db<{ created: boolean }[]>`
    SELECT public.prepare_inference_request_logs_month(${`${month}-01`}::date) AS created
  `;
  return row?.created === true;
}

export async function ensureInferenceRequestLogPartitions(
  db: SQL,
  monthsAhead = 3,
): Promise<string[]> {
  if (!Number.isInteger(monthsAhead) || monthsAhead < 0 || monthsAhead > 24) {
    throw new RangeError("monthsAhead must be an integer between 0 and 24");
  }
  const currentMonth = await queryCurrentUtcMonth(db);
  const ensured: string[] = [];
  for (let offset = 0; offset <= monthsAhead; offset++) {
    const month = addUtcMonths(currentMonth, offset);
    await prepareInferenceRequestLogsMonth(db, month);
    ensured.push(month);
  }
  return ensured;
}

export async function dropExpiredInferenceRequestLogPartitions(
  db: SQL,
  retentionDays = 30,
): Promise<string[]> {
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) {
    throw new RangeError("retentionDays must be an integer between 1 and 3650");
  }
  const [row] = await db<{ dropped: string[] | null }[]>`
    SELECT public.drop_expired_inference_request_logs_partitions(${retentionDays}::integer) AS dropped
  `;
  return Array.isArray(row?.dropped) ? row.dropped : [];
}
