import type { SQL } from "bun";
import { readPointAttention } from "./point-reports.ts";

const refundStates = ["DEBITING", "READY", "RESTORING", "FINALIZING"] as const;
type RefundState = (typeof refundStates)[number];
type RefundBacklog = {
  state: RefundState;
  pending: number;
  overdue: number;
  oldest_timestamp: number;
};

export async function pointMetrics(db: SQL): Promise<string> {
  const [attention, backlog] = await Promise.all([
    readPointAttention(db),
    db<RefundBacklog[]>`
      SELECT CASE WHEN finalize_pending THEN 'FINALIZING' ELSE state END AS state,
        count(*)::int AS pending,
        (count(*) FILTER (WHERE created_at < now() - interval '1 hour'))::int AS overdue,
        extract(epoch FROM min(created_at))::float8 AS oldest_timestamp
      FROM public.point_refunds
      WHERE state IN ('DEBITING', 'READY', 'RESTORING') OR finalize_pending
      GROUP BY 1
    `,
  ]);
  const lines = [
    "# TYPE stg_console_points_metrics_ready gauge",
    "stg_console_points_metrics_ready 1",
    "# TYPE stg_console_points_orders_pending gauge",
    `stg_console_points_orders_pending{reason="awaiting_credit"} ${attention.awaiting_credit}`,
    `stg_console_points_orders_pending{reason="payment_review"} ${attention.payment_review}`,
    `stg_console_points_orders_pending{reason="bonus_failure"} ${attention.bonus_failures}`,
    "# TYPE stg_console_points_payment_exceptions_pending gauge",
    `stg_console_points_payment_exceptions_pending ${attention.payment_exceptions}`,
  ];
  for (const [metric, field] of [
    ["refunds_pending", "pending"],
    ["refunds_overdue", "overdue"],
    ["refund_oldest_timestamp_seconds", "oldest_timestamp"],
  ] as const) {
    lines.push(`# TYPE stg_console_points_${metric} gauge`);
    for (const state of refundStates) {
      const count = backlog.find((item) => item.state === state)?.[field] ?? 0;
      lines.push(`stg_console_points_${metric}{state="${state}"} ${count}`);
    }
  }
  return `${lines.join("\n")}\n`;
}
