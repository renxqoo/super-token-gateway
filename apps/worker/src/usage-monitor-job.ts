import {
  runUsageMonitorEvaluation,
  type UsageMonitorJobOptions,
  type UsageMonitorJobSummary,
} from "@gateway/billing";
import type { SQL } from "bun";

export type { UsageMonitorJobOptions, UsageMonitorJobSummary };

export function runUsageMonitorJob(
  db: SQL,
  options?: UsageMonitorJobOptions,
): Promise<UsageMonitorJobSummary> {
  return runUsageMonitorEvaluation(db, options);
}
