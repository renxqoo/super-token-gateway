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
      expect(result.status >= 400 && result.status < 600, label).toBe(true);
      expect(result.responseHeaders.get("location"), label).toBeNull();
      expect(result.dispatches, label).toBe(1);
      expect(result.finalized.length, label).toBe(1);
      expect(result.finalized[0], label).not.toBe("SETTLED");
      if (result.finalized[0] === "RELEASED") released.push(upstreamStatus);
    }
    expect(released).toEqual(expect.arrayContaining(releasedByContract));
  },
);
