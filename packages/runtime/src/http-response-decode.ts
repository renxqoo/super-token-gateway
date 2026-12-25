import type { ClientRequest, IncomingMessage } from "node:http";
import { Readable, pipeline, type Transform } from "node:stream";
import {
  createBrotliDecompress,
  createGunzip,
  createInflate,
  createZstdDecompress,
} from "node:zlib";
import { GatewayError } from "@gateway/contracts";

export const MAX_CONTENT_ENCODING_DEPTH = 3;

const DECOMPRESSORS = {
  gzip: createGunzip,
  "x-gzip": createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress,
  zstd: createZstdDecompress,
} as const;

type SupportedEncoding = keyof typeof DECOMPRESSORS;

export function parseContentEncodings(headerValue: string): string[] {
  if (!headerValue) return [];
  const encodings = headerValue
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value && value !== "identity");
  if (encodings.length > MAX_CONTENT_ENCODING_DEPTH) {
    throw new GatewayError(
      502,
      "upstream_invalid_encoding",
      "Upstream response exceeds maximum Content-Encoding chain depth",
    );
  }
  return encodings;
}

export function canDecompressEncodings(encodings: readonly string[]): boolean {
  return encodings.length > 0 && encodings.every((value) => Object.hasOwn(DECOMPRESSORS, value));
}

export function createDecompressionChain(encodings: readonly string[]): Transform[] {
  const streams: Transform[] = [];
  for (let i = encodings.length - 1; i >= 0; i--) {
    const encoding = encodings[i] as SupportedEncoding;
    streams.push(DECOMPRESSORS[encoding]());
  }
  return streams;
}

export function buildResponseHeaders(rawHeaders: string[]): Headers | Record<string, string> {
  const record: Record<string, string> = {};
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const k = rawHeaders[i]!.toLowerCase();
    const v = rawHeaders[i + 1]!;
    if (k in record) {
      const headers = new Headers();
      for (let j = 0; j < rawHeaders.length; j += 2) {
        headers.append(rawHeaders[j]!, rawHeaders[j + 1]!);
      }
      return headers;
    }
    record[k] = v;
  }
  return record;
}

function inspectRawResponseHeaders(rawHeaders: string[]): {
  contentEncoding: string;
  contentType: string;
  contentLengthStr: string | null;
  transferEncoding: string | null;
} {
  let contentEncoding = "";
  let contentType = "";
  let contentLengthStr: string | null = null;
  let transferEncoding: string | null = null;
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const k = rawHeaders[i]!.toLowerCase();
    const v = rawHeaders[i + 1]!;
    if (k === "content-encoding") {
      contentEncoding = contentEncoding ? `${contentEncoding},${v}` : v;
    } else if (k === "content-type") contentType = v;
    else if (k === "content-length") contentLengthStr = v;
    else if (k === "transfer-encoding") transferEncoding = v;
  }
  return { contentEncoding, contentType, contentLengthStr, transferEncoding };
}

function readSmallBufferedResponse(
  request: ClientRequest,
  response: IncomingMessage,
  status: number,
  rawHeaders: string[],
  contentLen: number,
  bufferedBodies: WeakMap<Response, Uint8Array>,
  resolve: (res: Response) => void,
  reject: (err: unknown) => void,
): void {
  const chunks: Buffer[] = [];
  let total = 0;
  let settled = false;
  const cleanup = () => {
    response.off("data", onData);
    response.off("end", onEnd);
    response.off("error", onError);
    response.off("aborted", onPrematureClose);
    response.off("close", onClose);
  };
  const onData = (chunk: Buffer) => {
    chunks.push(chunk);
    total += chunk.byteLength;
  };
  const onPrematureClose = () => {
    if (settled) return;
    settled = true;
    cleanup();
    request.destroy();
    reject(new Error("Upstream closed connection prematurely"));
  };
  const onEnd = () => {
    if (settled) return;
    if (!response.complete || total < contentLen) {
      onPrematureClose();
      return;
    }
    settled = true;
    cleanup();
    const buf =
      chunks.length === 1
        ? chunks[0]!
        : chunks.length === 0
          ? new Uint8Array(0)
          : Buffer.concat(chunks, total);
    const res = new Response(buf as BodyInit, {
      status,
      headers: buildResponseHeaders(rawHeaders),
    });
    bufferedBodies.set(res, buf);
    resolve(res);
  };
  const onError = (err: Error) => {
    if (settled) return;
    settled = true;
    cleanup();
    reject(err);
  };
  const onClose = () => {
    if (!response.complete) onPrematureClose();
  };
  response.on("data", onData);
  response.once("end", onEnd);
  response.once("error", onError);
  response.once("aborted", onPrematureClose);
  response.once("close", onClose);
}

export function handleNodeIncomingResponse({
  request,
  response,
  method,
  bufferedBodies,
  sseFraming,
  resolve,
  reject,
}: {
  request: ClientRequest;
  response: IncomingMessage;
  method: string;
  bufferedBodies: WeakMap<Response, Uint8Array>;
  sseFraming: WeakMap<Response, "chunked" | number>;
  resolve: (res: Response) => void;
  reject: (err: unknown) => void;
}): void {
  try {
    const status = response.statusCode ?? 502;
    const rawHeaders = response.rawHeaders;
    const { contentEncoding, contentType, contentLengthStr, transferEncoding } =
      inspectRawResponseHeaders(rawHeaders);

    if (status === 204 || status === 205 || status === 304 || method === "HEAD") {
      response.resume();
      resolve(new Response(null, { status, headers: buildResponseHeaders(rawHeaders) }));
      return;
    }

    const encodings = parseContentEncodings(contentEncoding);
    const isSse = /^text\/event-stream(?:\s*;|$)/i.test(contentType);
    const contentLen =
      contentLengthStr !== null && /^\d+$/.test(contentLengthStr) ? Number(contentLengthStr) : -1;

    if (encodings.length === 0 && !isSse && contentLen >= 0 && contentLen <= 65536) {
      readSmallBufferedResponse(
        request,
        response,
        status,
        rawHeaders,
        contentLen,
        bufferedBodies,
        resolve,
        reject,
      );
      return;
    }

    const output = new Headers();
    for (let i = 0; i < rawHeaders.length; i += 2) {
      output.append(rawHeaders[i]!, rawHeaders[i + 1]!);
    }
    let body: Readable = response;
    if (canDecompressEncodings(encodings)) {
      const streams = createDecompressionChain(encodings);
      body = streams.at(-1)!;
      pipeline([response, ...streams], () => {});
      output.delete("content-encoding");
      output.delete("content-length");
    }
    const result = new Response(
      Readable.toWeb(body, {
        strategy: { highWaterMark: 16384, size: (chunk: Uint8Array) => chunk.byteLength },
      }) as unknown as ReadableStream<Uint8Array>,
      { status, headers: output },
    );
    if (!encodings.length && isSse) {
      if (contentLengthStr === null && transferEncoding?.toLowerCase() === "chunked") {
        sseFraming.set(result, "chunked");
      } else if (
        transferEncoding === null &&
        contentLengthStr !== null &&
        /^\d+$/.test(contentLengthStr) &&
        Number.isSafeInteger(Number(contentLengthStr))
      ) {
        sseFraming.set(result, Number(contentLengthStr));
      }
    }
    resolve(result);
  } catch (error) {
    response.destroy();
    reject(error);
  }
}
