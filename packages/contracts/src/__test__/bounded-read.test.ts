import { expect, test } from "bun:test";
import { readBounded } from "../index.ts";

test("body budgets cancel chunked overflow and timeout instead of buffering forever", async () => {
  let cancels = 0;
  const stream = () =>
    new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(700));
      },
      cancel() {
        cancels++;
      },
    });
  await expect(readBounded(stream(), 1024)).rejects.toThrow("limit");
  expect(cancels).toBe(1);
  const controller = new AbortController();
  const pending = readBounded(new ReadableStream<Uint8Array>(), 1024, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow();
});
