import type { createConsoleTestHarness } from "./console-harness.ts";
type Harness = Awaited<ReturnType<typeof createConsoleTestHarness>>;
type Finding = {
  id: string;
  model: string;
  policy_version: string;
  channel_id: string;
  rule_key: string;
  matched: boolean;
  disposition: string;
  revision: number;
  evidence: {
    observed: string;
    reference: string;
    sample_count: number;
    samples: { event_id: string; request_id: string; charge_id: string; value: string }[];
  };
};

export function listUsageFindings(h: Harness, token?: string, query = "") {
  return h.adminApi<{ data: Finding[]; next_cursor: Record<string, string> | null }>(
    "GET",
    "/admin/v1/usage-monitor/findings" + query,
    token,
  );
}
