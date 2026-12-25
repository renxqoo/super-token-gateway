import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createModerationWebhookClient } from "../index.ts";

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/allow") {
        return Response.json({ action: "allow" });
      }
      if (url.pathname === "/block") {
        return Response.json({
          action: "block",
          rule_code: "POLICY_HATE",
          http_status: 400,
          message: "Blocked by guardrail",
        });
      }
      if (url.pathname === "/redact") {
        const body = (await req.json()) as { text: string };
        return Response.json({
          action: "redact",
          text: body.text.replace("secret", "[REDACTED]"),
        });
      }
      if (url.pathname === "/slow") {
        await Bun.sleep(250);
        return Response.json({ action: "allow" });
      }
      if (url.pathname === "/error") {
        return new Response("upstream failure", { status: 500 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

const baseInput = {
  request_id: "req-1",
  stage: "request" as const,
  model: "gpt-4o",
  operation: "chat",
  text: "hello secret world",
};

describe("moderation webhook client", () => {
  test("handles allow, block, and redact decisions over local server", async () => {
    const allowClient = createModerationWebhookClient({
      url: `${baseUrl}/allow`,
      allowPrivate: true,
    });
    const blockClient = createModerationWebhookClient({
      url: `${baseUrl}/block`,
      allowPrivate: true,
    });
    const redactClient = createModerationWebhookClient({
      url: `${baseUrl}/redact`,
      allowPrivate: true,
    });
    try {
      expect(await allowClient.check(baseInput)).toEqual({ action: "allow" });
      expect(await blockClient.check(baseInput)).toEqual({
        action: "block",
        rule_code: "POLICY_HATE",
        http_status: 400,
        message: "Blocked by guardrail",
      });
      expect(await redactClient.check(baseInput)).toEqual({
        action: "redact",
        text: "hello [REDACTED] world",
      });
    } finally {
      allowClient.close();
      blockClient.close();
      redactClient.close();
    }
  });

  test("honors timeout fail-open vs fail-closed and blocks SSRF loopback when allowPrivate is false", async () => {
    const failOpen = createModerationWebhookClient({
      url: `${baseUrl}/slow`,
      timeoutMs: 40,
      failurePolicy: "fail_open",
      allowPrivate: true,
    });
    const failClosed = createModerationWebhookClient({
      url: `${baseUrl}/slow`,
      timeoutMs: 40,
      failurePolicy: "fail_closed",
      allowPrivate: true,
    });
    const httpErrorClosed = createModerationWebhookClient({
      url: `${baseUrl}/error`,
      failurePolicy: "fail_closed",
      allowPrivate: true,
    });
    const ssrfBlocked = createModerationWebhookClient({
      url: `${baseUrl}/allow`,
      failurePolicy: "fail_closed",
      allowPrivate: false,
    });
    try {
      const openDecision = await failOpen.check(baseInput);
      expect(openDecision).toEqual({
        action: "allow",
        fail_open_bypassed: true,
        fault_code: "moderation_timeout",
      });

      const closedDecision = await failClosed.check(baseInput);
      expect(closedDecision).toEqual({
        action: "block",
        rule_code: "moderation_timeout",
        http_status: 503,
        message: "Moderation service unavailable",
        fault: true,
      });

      const errDecision = await httpErrorClosed.check(baseInput);
      expect(errDecision).toEqual({
        action: "block",
        rule_code: "moderation_http_500",
        http_status: 503,
        message: "Moderation service unavailable",
        fault: true,
      });

      const ssrfDecision = await ssrfBlocked.check(baseInput);
      expect(ssrfDecision).toEqual({
        action: "block",
        rule_code: "unsafe_upstream",
        http_status: 503,
        message: "Moderation service unavailable",
        fault: true,
      });
    } finally {
      failOpen.close();
      failClosed.close();
      httpErrorClosed.close();
      ssrfBlocked.close();
    }
  });
});
