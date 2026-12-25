import { writeFile } from "node:fs/promises";

export type WorkerSlotAssignment = {
  readonly port: number;
  readonly rawKeys: readonly string[];
  readonly hotspotKey?: string | undefined;
};

export type BenchWorkerConfig = {
  readonly workerIndex: number;
  readonly warmupMs: number;
  readonly durationMs: number;
  readonly firstHalfOutPath: string;
  readonly secondHalfOutPath: string;
  readonly slots: readonly WorkerSlotAssignment[];
};

export type BenchWorkerResult = {
  readonly workerIndex: number;
  readonly ok: number;
  readonly errors: number;
  readonly firstHalfCount: number;
  readonly secondHalfCount: number;
  readonly elapsedMs: number;
  readonly errorSamples: readonly string[];
};

const HEADER_END = Buffer.from("\r\n\r\n");
const REQUEST_BODY = JSON.stringify({
  model: "gpt-4o",
  max_tokens: 32,
  messages: [{ role: "user", content: "ping" }],
});
const REQUEST_BODY_BYTES = Buffer.byteLength(REQUEST_BODY);

function buildRequestFrame(port: number, rawKey: string): Uint8Array {
  const frame =
    `POST /v1/chat/completions HTTP/1.1\r\n` +
    `Host: 127.0.0.1:${port}\r\n` +
    `Authorization: Bearer ${rawKey}\r\n` +
    `Content-Type: application/json\r\n` +
    `Connection: keep-alive\r\n` +
    `Content-Length: ${REQUEST_BODY_BYTES}\r\n\r\n` +
    REQUEST_BODY;
  return new TextEncoder().encode(frame);
}

type PendingResponse = {
  resolve: (status: number, bodySnippet: string, closeAfter: boolean) => void;
  reject: (err: Error) => void;
};

type ConnState = {
  socket: Bun.Socket<ConnState> | null;
  closed: boolean;
  pending: PendingResponse | null;
  writeBuf: Uint8Array | null;
  writeOffset: number;
  buf: Buffer;
  headerParsed: boolean;
  status: number;
  contentLength: number;
  isChunked: boolean;
  connectionClose: boolean;
  bodyBytes: Buffer;
  chunkRemaining: number;
  chunkState: "size" | "data" | "crlf" | "trailers";
};

function createConnState(): ConnState {
  return {
    socket: null,
    closed: false,
    pending: null,
    writeBuf: null,
    writeOffset: 0,
    buf: Buffer.alloc(0),
    headerParsed: false,
    status: 0,
    contentLength: -1,
    isChunked: false,
    connectionClose: false,
    bodyBytes: Buffer.alloc(0),
    chunkRemaining: 0,
    chunkState: "size",
  };
}

function flushConnWrite(st: ConnState): void {
  const sock = st.socket;
  const buf = st.writeBuf;
  if (!sock || !buf || st.closed) return;
  while (st.writeOffset < buf.byteLength) {
    const written = sock.write(buf.subarray(st.writeOffset));
    if (written <= 0) return;
    st.writeOffset += written;
  }
  st.writeBuf = null;
  st.writeOffset = 0;
  sock.flush();
}

function resetParser(st: ConnState): void {
  st.headerParsed = false;
  st.status = 0;
  st.contentLength = -1;
  st.isChunked = false;
  st.connectionClose = false;
  st.bodyBytes = Buffer.alloc(0);
  st.chunkRemaining = 0;
  st.chunkState = "size";
}

function finishResponse(st: ConnState): void {
  const pending = st.pending;
  const status = st.status;
  const closeAfter = st.connectionClose;
  const snippet = status !== 200 ? st.bodyBytes.subarray(0, 200).toString("utf8") : "";
  st.pending = null;
  resetParser(st);
  if (closeAfter) {
    st.closed = true;
    try {
      st.socket?.end();
    } catch {
      void 0;
    }
    st.socket = null;
  }
  pending?.resolve(status, snippet, closeAfter);
}

function consumeChunked(st: ConnState): boolean {
  while (st.buf.length > 0) {
    if (st.chunkState === "size") {
      const idx = st.buf.indexOf("\r\n");
      if (idx === -1) return false;
      const line = st.buf.subarray(0, idx).toString("ascii").split(";", 1)[0]!.trim();
      const size = Number.parseInt(line, 16);
      st.buf = st.buf.subarray(idx + 2);
      if (!Number.isFinite(size) || size < 0) {
        const p = st.pending;
        st.pending = null;
        p?.reject(new Error(`Invalid chunk size: ${line}`));
        return false;
      }
      if (size === 0) {
        st.chunkState = "trailers";
      } else {
        st.chunkRemaining = size;
        st.chunkState = "data";
      }
    } else if (st.chunkState === "data") {
      if (st.buf.length < st.chunkRemaining) {
        if (st.status !== 200 && st.bodyBytes.length < 256) {
          st.bodyBytes = Buffer.concat([st.bodyBytes, st.buf]);
        }
        st.chunkRemaining -= st.buf.length;
        st.buf = Buffer.alloc(0);
        return false;
      }
      if (st.status !== 200 && st.bodyBytes.length < 256) {
        st.bodyBytes = Buffer.concat([st.bodyBytes, st.buf.subarray(0, st.chunkRemaining)]);
      }
      st.buf = st.buf.subarray(st.chunkRemaining);
      st.chunkRemaining = 0;
      st.chunkState = "crlf";
    } else if (st.chunkState === "crlf") {
      if (st.buf.length < 2) return false;
      st.buf = st.buf.subarray(2);
      st.chunkState = "size";
    } else {
      if (st.buf.length >= 2 && st.buf[0] === 13 && st.buf[1] === 10) {
        st.buf = st.buf.subarray(2);
        return true;
      }
      const end = st.buf.indexOf(HEADER_END);
      if (end === -1) return false;
      st.buf = st.buf.subarray(end + 4);
      return true;
    }
  }
  return false;
}

function processSocketData(st: ConnState, chunk: Buffer): void {
  if (!st.pending) return;
  st.buf = st.buf.length === 0 ? Buffer.from(chunk) : Buffer.concat([st.buf, chunk]);
  if (!st.headerParsed) {
    const sep = st.buf.indexOf(HEADER_END);
    if (sep === -1) return;
    const headerText = st.buf.subarray(0, sep).toString("latin1");
    st.buf = st.buf.subarray(sep + 4);
    const lines = headerText.split("\r\n");
    const statusParts = (lines[0] ?? "").split(" ");
    st.status = Number(statusParts[1] ?? "0");
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i]!;
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const k = line.slice(0, colon).trim().toLowerCase();
      const v = line.slice(colon + 1).trim();
      if (k === "content-length") st.contentLength = Number(v);
      else if (k === "transfer-encoding" && v.toLowerCase().includes("chunked"))
        st.isChunked = true;
      else if (k === "connection" && v.toLowerCase().includes("close")) st.connectionClose = true;
    }
    st.headerParsed = true;
  }

  if (st.isChunked) {
    if (consumeChunked(st)) finishResponse(st);
    return;
  }
  if (st.contentLength >= 0) {
    if (st.buf.length < st.contentLength) return;
    if (st.status !== 200) {
      st.bodyBytes = st.buf.subarray(0, Math.min(256, st.contentLength));
    }
    st.buf = st.buf.subarray(st.contentLength);
    finishResponse(st);
  }
}

async function openKeepAliveConn(port: number): Promise<ConnState> {
  const st = createConnState();
  const socket = await Bun.connect<ConnState>({
    hostname: "127.0.0.1",
    port,
    data: st,
    socket: {
      open(sock) {
        sock.data.socket = sock;
      },
      data(sock, data) {
        processSocketData(sock.data, data);
      },
      drain(sock) {
        flushConnWrite(sock.data);
      },
      close(sock) {
        const s = sock.data;
        s.closed = true;
        s.socket = null;
        if (s.pending) {
          const p = s.pending;
          s.pending = null;
          p.reject(new Error("socket_closed_mid_response"));
        }
      },
      error(sock, err) {
        const s = sock.data;
        s.closed = true;
        s.socket = null;
        if (s.pending) {
          const p = s.pending;
          s.pending = null;
          p.reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
      connectError(_sock, err) {
        st.closed = true;
        if (st.pending) {
          const p = st.pending;
          st.pending = null;
          p.reject(err instanceof Error ? err : new Error(String(err)));
        }
      },
    },
  });
  st.socket = socket;
  return st;
}

async function sendOne(
  connRef: { conn: ConnState | null },
  port: number,
  frame: Uint8Array,
): Promise<{ status: number; error?: string }> {
  if (!connRef.conn || connRef.conn.closed || !connRef.conn.socket) {
    connRef.conn = await openKeepAliveConn(port);
  }
  const st = connRef.conn;
  return new Promise<{ status: number; error?: string }>((resolve) => {
    st.pending = {
      resolve(status, snippet) {
        if (status === 200) resolve({ status });
        else resolve({ status, error: `HTTP ${status}: ${snippet}` });
      },
      reject(err) {
        connRef.conn = null;
        resolve({ status: 0, error: err.message });
      },
    };
    const sock = st.socket;
    if (!sock) {
      st.pending = null;
      connRef.conn = null;
      resolve({ status: 0, error: "socket_unavailable" });
      return;
    }
    st.writeBuf = frame;
    st.writeOffset = 0;
    flushConnWrite(st);
  });
}

async function readLineFromStdin(): Promise<string> {
  const reader = Bun.stdin.stream().getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return buf.trim();
      buf += decoder.decode(part.value, { stream: true });
      const nl = buf.indexOf("\n");
      if (nl !== -1) return buf.slice(0, nl).trim();
    }
  } finally {
    reader.releaseLock();
  }
}

async function main(): Promise<void> {
  const cfgArg = process.argv.find((a) => a.startsWith("--config="));
  if (!cfgArg) throw new Error("--config=<path> is required");
  const cfg = (await Bun.file(cfgArg.slice("--config=".length)).json()) as BenchWorkerConfig;

  const frameCache = new Map<string, Uint8Array>();
  const slotRunners = cfg.slots.map((slot) => {
    const getFrame = (rawKey: string) => {
      const k = `${slot.port}:${rawKey}`;
      let f = frameCache.get(k);
      if (!f) {
        f = buildRequestFrame(slot.port, rawKey);
        frameCache.set(k, f);
      }
      return f;
    };
    const frames = slot.rawKeys.map(getFrame);
    const hotspotFrame = slot.hotspotKey ? getFrame(slot.hotspotKey) : null;
    return {
      port: slot.port,
      frames,
      hotspotFrame,
      reqCursor: 0,
      coldCursor: 0,
      connRef: { conn: null as ConnState | null },
    };
  });

  const nextFrame = (sr: (typeof slotRunners)[number]): Uint8Array => {
    const seq = sr.reqCursor++;
    if (sr.hotspotFrame && seq % 4 === 0) return sr.hotspotFrame;
    return sr.frames[sr.coldCursor++ % sr.frames.length]!;
  };

  await Promise.all(
    slotRunners.map(async (sr) => {
      sr.connRef.conn = await openKeepAliveConn(sr.port);
    }),
  );

  if (cfg.warmupMs > 0) {
    const warmupEnd = performance.now() + cfg.warmupMs;
    await Promise.all(
      slotRunners.map(async (sr) => {
        while (performance.now() < warmupEnd) {
          const frame = nextFrame(sr);
          await sendOne(sr.connRef, sr.port, frame);
        }
      }),
    );
  }

  process.stdout.write(`${JSON.stringify({ event: "warmed", workerIndex: cfg.workerIndex })}\n`);
  const signal = await readLineFromStdin();
  if (signal !== "go") {
    throw new Error(`Unexpected worker command: ${signal}`);
  }

  const firstHalfUs: number[] = [];
  const secondHalfUs: number[] = [];
  const errorSamples: string[] = [];
  let ok = 0;
  let errors = 0;

  const startMs = performance.now();
  const halfMs = startMs + cfg.durationMs / 2;
  const endMs = startMs + cfg.durationMs;

  await Promise.all(
    slotRunners.map(async (sr) => {
      for (;;) {
        const reqStart = performance.now();
        if (reqStart >= endMs) break;
        const frame = nextFrame(sr);
        const res = await sendOne(sr.connRef, sr.port, frame);
        const latUs = Math.max(0, Math.round((performance.now() - reqStart) * 1000));
        if (res.status === 200) {
          ok += 1;
          if (reqStart < halfMs) firstHalfUs.push(latUs);
          else secondHalfUs.push(latUs);
        } else {
          errors += 1;
          if (errorSamples.length < 10) {
            errorSamples.push(res.error ?? `HTTP ${res.status}`);
          }
        }
      }
    }),
  );

  const elapsedMs = performance.now() - startMs;

  for (const sr of slotRunners) {
    try {
      sr.connRef.conn?.socket?.end();
    } catch {
      void 0;
    }
  }

  const firstArr = Uint32Array.from(firstHalfUs);
  const secondArr = Uint32Array.from(secondHalfUs);
  await Promise.all([
    writeFile(
      cfg.firstHalfOutPath,
      new Uint8Array(firstArr.buffer, firstArr.byteOffset, firstArr.byteLength),
    ),
    writeFile(
      cfg.secondHalfOutPath,
      new Uint8Array(secondArr.buffer, secondArr.byteOffset, secondArr.byteLength),
    ),
  ]);

  const result: BenchWorkerResult = {
    workerIndex: cfg.workerIndex,
    ok,
    errors,
    firstHalfCount: firstArr.length,
    secondHalfCount: secondArr.length,
    elapsedMs,
    errorSamples,
  };
  process.stdout.write(`${JSON.stringify({ event: "done", result })}\n`);
}

if (import.meta.main) {
  await main();
}
