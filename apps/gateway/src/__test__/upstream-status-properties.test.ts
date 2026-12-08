import { expect, test } from "bun:test";
import { invokeInference } from "./proxy-response-harness.ts";

const releasedByContract = [400, 401, 403, 404, 413, 422, 429, 500, 502, 503, 504, 529];

test.each([{ stream: false }, { stream: true }])(
  "property: every upstream status from 300 to 599 ends the hold once without a charge or redirect (stream=$stream)",
  async ({ stream }) => {
    const body = JSON.stringify({ error: { message: "upstream failure" } });
    const released: number[] = [];
    for (let upstreamStatus = 300; upstreamStatus < 600; upstreamStatus++) {
      const result = await invokeInference(body, {
        stream,
        upstreamStatus,
        responseContentType: "application/json",
      });
      const label = `upstream ${upstreamStatus} -> ${result.status} ${result.finalized.join(",")}`;
      const rateLimited = upstreamStatus === 429;
      const authentication = [401, 403].includes(upstreamStatus);
      const timedOut = [408, 504].includes(upstreamStatus);
      const clientRejected = [400, 422].includes(upstreamStatus);
      expect(result.status, label).toBe(
        rateLimited ? 429 : timedOut ? 504 : clientRejected ? 400 : 502,
      );
      expect(JSON.parse(result.wire).error.code, label).toBe(
        rateLimited
          ? "upstream_rate_limited"
          : upstreamStatus === 402
            ? "upstream_quota_depleted"
            : authentication
              ? "upstream_auth_error"
              : timedOut
                ? "upstream_timeout"
                : clientRejected
                  ? "upstream_client_error"
                  : "upstream_error",
      );
      expect(result.responseHeaders.get("location"), label).toBeNull();
      expect(result.dispatches, label).toBe(1);
      expect(result.finalized.length, label).toBe(1);
      expect(result.finalized[0], label).not.toBe("SETTLED");
      if (result.finalized[0] === "RELEASED") released.push(upstreamStatus);
    }
    expect(released).toEqual(expect.arrayContaining(releasedByContract));
  },
);
