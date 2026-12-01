import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import { inspectRawMultipartParts } from "../fixtures/multipart-wire.ts";
import {
  db,
  fakeUpstream,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

test.each([
  {
    filename: "source.png",
    mime: "image/png",
    bytes: Uint8Array.of(137, 0, 255, 10),
    tags: ["first", "second"],
  },
  {
    filename: "source",
    mime: "image/webp",
    bytes: Uint8Array.from({ length: 257 }, (_, i) => i % 256),
    tags: ["same", "不同", "same"],
  },
  {
    filename: "original image.jpg",
    mime: "image/jpeg",
    bytes: Uint8Array.from({ length: 4097 }, (_, i) => 255 - (i % 256)),
    tags: ["last", "first"],
  },
])(
  "image edit failover preserves $filename and the order of repeated fields after the primary consumes them",
  async ({ filename, mime, bytes, tags }) => {
    const received: {
      channel: string;
      tags: string[];
      filename: string;
      mime: string;
      bytes: number[];
    }[] = [];
    async function captureUpload(channel: string, request: Request): Promise<void> {
      const parts = inspectRawMultipartParts(
        new Uint8Array(await request.arrayBuffer()),
        request.headers.get("content-type") ?? "",
      );
      const image = parts.find((part) => part.name === "image");
      if (!image?.filename || !image.contentType)
        throw new Error("Expected an image filename and MIME on the wire");
      received.push({
        channel,
        tags: parts
          .filter((part) => part.name === "tag")
          .map((part) => new TextDecoder().decode(part.bytes)),
        filename: image.filename,
        mime: image.contentType,
        bytes: Array.from(image.bytes),
      });
    }
    const primary = fakeUpstream("multipart-primary", {
      async respond(request) {
        await captureUpload("primary", request);
        return new Response(null, { status: 503 });
      },
    });
    const backup = fakeUpstream("multipart-backup", {
      async respond(request) {
        await captureUpload("backup", request);
        return Response.json({ data: [{ b64_json: "YWJj" }] });
      },
    });
    const runtime = createGatewayRuntime({ config: makeConfig(), db });
    try {
      await runtime.start();
      const fixture = await setup(runtime, [primary, backup], {
        operation: "image_edits",
        priority: [10, 0],
        maxAttempts: 2,
      });
      const form = new FormData();
      form.append("prompt", "Adjust contrast");
      for (const tag of tags) form.append("tag", tag);
      form.append("image", new File([bytes], filename, { type: mime }));
      const response = await fixture.editImage(form);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ data: [{ b64_json: "YWJj" }] });
      expect(received.map(({ channel }) => channel)).toEqual(["primary", "backup"]);
      for (const upload of received) {
        expect(upload).toMatchObject({
          tags,
          filename,
          mime,
          bytes: Array.from(bytes),
        });
      }
      expect(await fixture.charges()).toEqual({ n: 1, u: 1, atoms: "5" });
    } finally {
      backup.server.stop(true);
      primary.server.stop(true);
      await runtime.close();
    }
  },
);
