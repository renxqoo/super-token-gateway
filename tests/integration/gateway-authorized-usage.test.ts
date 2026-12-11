import { expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

const cases = [
  { name: "no-tool-reservation", toolsPriced: true, stream: false, usage: { output_tokens: 3 } },
  {
    name: "unrequested-tool",
    toolsPriced: true,
    stream: false,
    usage: { output_tokens: 3, server_tool_use: { web_search_requests: 2 } },
  },
  { name: "reported-output", toolsPriced: false, stream: false, usage: { output_tokens: 21 } },
  {
    name: "disabled-tool",
    toolsPriced: true,
    stream: false,
    usage: { output_tokens: 3, server_tool_use: { web_search_requests: 2 } },
  },
  {
    name: "changed-tool-cap",
    toolsPriced: true,
    stream: false,
    usage: { output_tokens: 3, server_tool_use: { web_search_requests: 2 } },
  },
  { name: "dropped-tool", toolsPriced: true, stream: false, usage: { output_tokens: 3 } },
  {
    name: "authorized-tool-at-limit",
    toolsPriced: true,
    stream: false,
    usage: { output_tokens: 3, server_tool_use: { web_search_requests: 1 } },
  },
  {
    name: "authorized-tool-over-limit",
    toolsPriced: true,
    stream: false,
    usage: { output_tokens: 3, server_tool_use: { web_search_requests: 2 } },
  },
  {
    name: "reviewed-cost",
    toolsPriced: false,
    stream: false,
    usage: { input_tokens: 900, output_tokens: 3 },
  },
  { name: "estimated-output", toolsPriced: false, stream: true, usage: undefined },
] as const;

test.each(cases)(
  "symptom: $name must respect the request's billing authorization",
  async (scenario) => {
    const requestedTool =
      scenario.name.startsWith("authorized-tool-") ||
      scenario.name === "dropped-tool" ||
      scenario.name === "changed-tool-cap";
    const tool = {
      type: "web_search_20250305",
      name: "web_search",
      max_uses: scenario.name === "changed-tool-cap" ? 2 : 1,
    };
    const h = await createConsoleTestHarness({
      enableWorker: false,
      gatewayConfigOverrides: { privateUpstreamCidrs: ["127.0.0.0/8"] },
    });
    const outbound: Record<string, unknown>[] = [];
    const supplier = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        if (req.method === "GET") return Response.json({ data: [{ id: "local-model" }] });
        const body = (await req.json()) as Record<string, unknown>;
        outbound.push(body);
        const message = {
          type: "message",
          id: "msg_audit",
          role: "assistant",
          model: body.model,
          content: [{ type: "text", text: "OK" }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 40, ...scenario.usage },
        };
        if (!scenario.stream) return Response.json(message);
        const frames = [
          {
            type: "message_start",
            message: {
              ...message,
              content: [],
              stop_reason: null,
              usage: { input_tokens: 40, output_tokens: 0 },
            },
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          {
            type: "content_block_delta",
            index: 0,
            delta: {
              type: "text_delta",
              text: "The gateway emitted a plain text reply. ".repeat(5),
            },
          },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null } },
          { type: "message_stop" },
        ];
        return new Response(
          frames
            .map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    try {
      const { accessToken } = await h.bootstrapAdmin();
      const member = await h.registerUser("usage-authorization@example.test");
      const accountId = member.defaultBillingAccountId;
      const admin = async <T>(path: string, body: unknown) => {
        const result = await h.adminApi<T>("POST", "/admin/v1" + path, accessToken, body);
        expect([200, 201], JSON.stringify(result.data)).toContain(result.status);
        return result.data;
      };
      const gateway = async <T>(method: string, path: string, body: Record<string, unknown>) => {
        const result = await h.gatewayInternalApi<T>(method, "/internal/v1" + path, body);
        expect([200, 201], JSON.stringify(result.data)).toContain(result.status);
        return result.data;
      };
      const provider = await gateway<{ id: string }>("PUT", "/plugins", {
        name: "usage-authorization",
        version: "1.0.0",
        capability: "PROVIDER",
        kind: "DECLARATIVE",
        provider_config: {
          base_dialect: "anthropic_messages",
          usage_dialect: "anthropic",
          stream_framing: "sse",
          auth: { scheme: "bearer" },
          endpoints: { messages: { path: "/v1/messages" } },
        },
      });
      await gateway("POST", "/plugin-releases", {
        id: crypto.randomUUID(),
        expected_epoch: h.gateway.snapshot.get().epoch,
        targets: [{ plugin_id: provider.id }],
      });
      const supplierAccount = await admin<{ id: string }>("/upstream-accounts", {
        name: "usage authorization",
      });
      const channel = await h.createActiveChannel<{ id: string }>(accessToken, {
        account_id: supplierAccount.id,
        name: "usage authorization",
        adapter_version_id: provider.id,
        base_url: supplier.url.origin,
        api_key: "local-fixture",
        ...(scenario.name === "dropped-tool"
          ? { adapter_config: { request_transforms: [{ op: "drop", path: "tools" }] } }
          : scenario.name === "changed-tool-cap"
            ? {
                adapter_config: {
                  request_transforms: [
                    { op: "force_set", path: "tools", value: [{ ...tool, max_uses: 1 }] },
                  ],
                },
              }
            : {}),
      });
      expect(channel.status, JSON.stringify(channel.data)).toBe(201);
      await gateway("POST", `/upstream-accounts/${supplierAccount.id}/recharges`, {
        currency: "USD",
        external_ref: "fund-supplier",
        amount_atoms: "5000000",
      });
      await admin(`/finance/billing-accounts/${accountId}/topups`, {
        external_ref: "fund-customer",
        amount_atoms: requestedTool
          ? "50000"
          : scenario.name === "disabled-tool"
            ? "18000"
            : scenario.name === "reviewed-cost"
              ? "5000"
              : "1000",
      });
      const key = await h.clientApi<{ key: string }>(
        "POST",
        `/api/v1/billing-accounts/${accountId}/api-keys`,
        member.accessToken,
        { name: "test" },
      );
      expect(key.status).toBe(201);
      const rate = (side: string) =>
        gateway<{ id: string }>("POST", "/prices", {
          side,
          currency: "USD",
          rates: {
            input_tokens: { numerator: "2", denominator: "1" },
            output_tokens: { numerator: "3", denominator: "1" },
            ...(scenario.toolsPriced
              ? { web_search_calls: { numerator: "1000", denominator: "1" } }
              : {}),
          },
          ceilings: {
            input_tokens: "8192",
            output_tokens: "128",
            ...(scenario.toolsPriced ? { web_search_calls: "4" } : {}),
          },
        });
      const customer = await rate("CUSTOMER");
      const cost = await rate("SUPPLIER");
      await gateway("PUT", "/models", {
        name: "usage-policy",
        operations: ["messages"],
        max_output_tokens: 64,
      });
      await gateway("PUT", "/routes", {
        model_name: "usage-policy",
        channel_id: channel.data.id,
        upstream_model: "local-model",
        operation_allowlist: ["messages"],
        billing_price_id: customer.id,
        cost_version_id: cost.id,
        retry_policy: { max_attempts: 1 },
      });
      const res = await fetch(h.gatewayPublicUrl + "/v1/messages", {
        method: "POST",
        headers: { authorization: "Bearer " + key.data.key, "content-type": "application/json" },
        body: JSON.stringify({
          model: "usage-policy",
          max_tokens: 18,
          stream: scenario.stream,
          messages: [{ role: "user", content: "Please answer OK" }],
          ...(requestedTool || scenario.name === "disabled-tool" ? { tools: [tool] } : {}),
          ...(scenario.name === "disabled-tool" ? { tool_choice: { type: "none" } } : {}),
        }),
      });
      const body = await res.text();
      const requestId = res.headers.get("x-request-id");
      const { hold, charge } = await h.gateway.queries.getRequestBilling(requestId!);
      if (scenario.name === "dropped-tool" || scenario.name === "changed-tool-cap") {
        expect(res.status).toBe(422);
        expect(body).toContain("conversion_loss");
        expect(outbound).toHaveLength(0);
        expect(hold).toBeNull();
        return;
      }
      expect(outbound, body).toHaveLength(1);
      expect(outbound[0]!.max_tokens).toBe(18);
      expect(outbound[0]!.tools).toEqual(
        requestedTool || scenario.name === "disabled-tool" ? [tool] : undefined,
      );
      if (scenario.name === "disabled-tool") {
        expect(outbound[0]!.tool_choice).toEqual({ type: "none" });
        expect(hold?.heldAtoms).toBe("16438");
      }
      if (scenario.name === "no-tool-reservation") {
        expect(res.status).toBe(200);
        expect(hold?.state).toBe("SETTLED");
        expect(charge?.customerAtoms).toBe("89");
      } else if (scenario.name === "authorized-tool-at-limit") {
        expect(res.status).toBe(200);
        expect(hold?.heldAtoms).toBe("17438");
        expect(charge?.customerAtoms).toBe("1089");
      } else if (scenario.name === "reviewed-cost") {
        expect(res.status).toBe(200);
        expect(charge?.supplierCostAtoms).toBe("1809");
        const attempt = hold?.supplierHolds[0];
        expect(attempt?.overrun?.state).toBe("PENDING");
        const path = `/finance/requests/${requestId}`;
        await admin(`${path}/attempts/${attempt!.attempt_id}/resolve`, {
          action: "CONFIRM_OVERRUN",
          supplier_cost_atoms: "89",
          auto_adjust: true,
          evidence_ref: "confirmed-cost",
          reason: "Confirmed fixture cost",
        });
        const detail = await h.adminApi<{ charge: Record<string, unknown> }>(
          "GET",
          "/admin/v1" + path,
          accessToken,
        );
        expect(detail.status).toBe(200);
        expect(detail.data.charge).toMatchObject({
          supplier_cost_atoms: "89",
          booked_supplier_cost_atoms: "1809",
          converted_supplier_cost_atoms: "89",
          gross_margin_atoms: "1720",
        });
      } else {
        expect(res.status).toBe(scenario.stream ? 200 : 502);
        expect(body).toContain("invalid_upstream_usage");
        expect(hold?.state).toBe("UNKNOWN");
        expect(charge).toBeNull();
        const diagnostic = await h.adminApi<{
          diagnostics: {
            attempts: {
              usage_outside_authorization?: { usage: Record<string, string>; source: string };
            }[];
          };
        }>("GET", `/admin/v1/finance/requests/${requestId}`, accessToken);
        const rejected = diagnostic.data.diagnostics.attempts[0]?.usage_outside_authorization;
        expect(rejected?.source).toBe(scenario.stream ? "estimated" : "observed");
        if (scenario.toolsPriced) expect(rejected?.usage.web_search_calls).toBe("2");
        else expect(Number(rejected?.usage.output_tokens)).toBeGreaterThan(18);
      }
    } finally {
      await supplier.stop(true);
      await h.close();
    }
  },
);
