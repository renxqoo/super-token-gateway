import {
  buildPostRequest,
  postJsonKeepAlive,
  warmHttpConnections,
  createFastHttp1BenchClient,
} from "./bench-http.ts";
import { Agent, request as httpRequest } from "node:http";

const DONE_MARKER = "data: [DONE]\n\n";

function buildIdempotentPostParts(
  target: { host: string; port: number },
  apiKey: string,
  payload: Buffer,
) {
  const body = payload.toString("utf8");
  return {
    prefix:
      `POST /v1/chat/completions HTTP/1.1\r\n` +
      `host: ${target.host}:${target.port}\r\n` +
      `authorization: Bearer ${apiKey}\r\n` +
      `content-type: application/json\r\n` +
      `content-length: ${payload.byteLength}\r\n` +
      `connection: keep-alive\r\n` +
      `idempotency-key: `,
    suffix: `\r\n\r\n${body}`,
  };
}

function postJsonKeepAliveWithIdempotency(
  agent: Agent,
  port: number,
  apiKey: string,
  payload: Buffer,
  expectDone: boolean,
  idempotencyKey: string,
): Promise<{ ok: boolean; status: number; errText?: string }> {
  return new Promise((resolveDone) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: "/v1/chat/completions",
        method: "POST",
        agent,
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          "content-length": payload.byteLength,
          "idempotency-key": idempotencyKey,
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        let sawDone = !expectDone;
        let tail = "";
        const errChunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => {
          if (status !== 200 && errChunks.length < 4) errChunks.push(chunk);
          if (status !== 200 || sawDone) return;
          const next = tail + chunk.toString("utf8");
          sawDone = next.includes(DONE_MARKER);
          tail = next.slice(1 - DONE_MARKER.length);
        });
        res.on("end", () =>
          resolveDone({
            ok: status === 200 && sawDone,
            status,
            ...(status !== 200
              ? { errText: Buffer.concat(errChunks).toString("utf8").slice(0, 160) }
              : {}),
          }),
        );
        res.on("error", (e) => resolveDone({ ok: false, status, errText: e.message }));
      },
    );
    req.on("error", (e) => resolveDone({ ok: false, status: 0, errText: e.message }));
    req.setTimeout(360_000, () => req.destroy(new Error("Benchmark HTTP request timed out")));
    req.end(payload);
  });
}

export function createProductionBenchmarkLoad({
  targets,
  walLsnBytes,
  readCombinedGatewayRss,
  ports,
  redisUrl,
  keys,
  fastClient,
  tenantAffinity,
  agent,
  gatewayNodes,
  percentile,
  warmLimitSockets,
  limitConcurrency,
  limitSeconds,
  idempotency = false,
  hotWalletShare = 0,
}: {
  targets: { host: string; port: number }[];
  walLsnBytes: () => Promise<bigint>;
  readCombinedGatewayRss: () => Promise<number>;
  ports: number[];
  redisUrl: string | undefined;
  keys: string[];
  fastClient: ReturnType<typeof createFastHttp1BenchClient> | undefined;
  tenantAffinity: boolean;
  agent: Agent;
  gatewayNodes: number;
  percentile: (sorted: number[], p: number) => number;
  warmLimitSockets: boolean;
  limitConcurrency: number[];
  limitSeconds: number;
  idempotency?: boolean;
  hotWalletShare?: number;
}) {
  async function runTimedLoad(
    label: string,
    model: string,
    keyPool: string[],
    concurrency: number,
    seconds: number,
    stream: boolean,
    opts?: { idempotency?: boolean; hotWalletShare?: number },
  ) {
    let completed = 0;
    let errors = 0;
    const sampleErrors: string[] = [];
    const useIdempotency = Boolean(opts?.idempotency);
    const activeHotShare = opts?.hotWalletShare ?? 0;
    const hotCount = Math.min(2, keyPool.length);
    const hotBasisPoints = activeHotShare > 0 ? Math.round(activeHotShare * 10_000) : 0;
    const idemPrefix = useIdempotency ? crypto.randomUUID().slice(0, 8) : "";
    const payload = Buffer.from(
      JSON.stringify({
        model,
        stream,
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 32,
      }),
    );
    const rawByTargetKey =
      fastClient && !useIdempotency
        ? targets.map((t) => keyPool.map((k) => buildPostRequest(t, k, payload)))
        : null;
    const idemPartsByTargetKey =
      fastClient && useIdempotency
        ? targets.map((t) => keyPool.map((k) => buildIdempotentPostParts(t, k, payload)))
        : null;
    const latencies: number[] = [];
    const firstHalfLatencies: number[] = [];
    const secondHalfLatencies: number[] = [];
    const walBefore = await walLsnBytes();
    const rssBefore = await readCombinedGatewayRss();
    const started = performance.now();
    const midpoint = started + seconds * 500;
    const stopAt = started + seconds * 1000;
    let cursor = 0;
    let hotCursor = 0;

    async function worker(workerIdx: number) {
      const rampDelay = Math.floor(workerIdx / 64) * 10;
      if (rampDelay > 0) await Bun.sleep(rampDelay);
      const targetIdx = workerIdx % ports.length;
      const affineStride = tenantAffinity && keyPool.length >= ports.length ? ports.length : 1;
      const affineCount = Math.floor((keyPool.length - 1 - targetIdx) / affineStride) + 1;
      const hotAffineStride = tenantAffinity && hotCount >= ports.length ? ports.length : 1;
      const hotAffineCount = Math.floor((hotCount - 1 - targetIdx) / hotAffineStride) + 1;
      while (performance.now() < stopAt) {
        const idx = cursor++;
        const isHot = hotBasisPoints > 0 && (idx * 1009) % 10_000 < hotBasisPoints;
        const keyIdx = isHot
          ? hotAffineStride > 1
            ? targetIdx + (hotCursor++ % hotAffineCount) * hotAffineStride
            : hotCursor++ % hotCount
          : affineStride > 1
            ? targetIdx + (idx % affineCount) * affineStride
            : idx % keyPool.length;
        const t0 = performance.now();
        let result: { ok: boolean; status: number; errText?: string };
        if (fastClient) {
          if (useIdempotency) {
            const part = idemPartsByTargetKey![targetIdx]![keyIdx]!;
            result = await fastClient.sendRaw(
              targetIdx,
              `${part.prefix}${idemPrefix}-${idx}${part.suffix}`,
              stream,
            );
          } else {
            result = await fastClient.sendRaw(
              targetIdx,
              rawByTargetKey![targetIdx]![keyIdx]!,
              stream,
            );
          }
        } else if (useIdempotency) {
          result = await postJsonKeepAliveWithIdempotency(
            agent,
            ports[targetIdx]!,
            keyPool[keyIdx]!,
            payload,
            stream,
            `${idemPrefix}-${idx}`,
          );
        } else {
          result = await postJsonKeepAlive(
            agent,
            ports[targetIdx]!,
            keyPool[keyIdx]!,
            payload,
            stream,
          );
        }
        if (result.ok) completed++;
        else {
          errors++;
          if (sampleErrors.length < 5)
            sampleErrors.push(`${result.status} ${result.errText ?? ""}`);
        }
        const elapsedMs = performance.now() - t0;
        latencies.push(elapsedMs);
        if (t0 < midpoint) firstHalfLatencies.push(elapsedMs);
        else secondHalfLatencies.push(elapsedMs);
      }
    }

    await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
    const elapsedSec = (performance.now() - started) / 1000;
    const walAfter = await walLsnBytes();
    const rssAfter = await readCombinedGatewayRss();
    latencies.sort((a, b) => a - b);
    firstHalfLatencies.sort((a, b) => a - b);
    secondHalfLatencies.sort((a, b) => a - b);
    const firstHalfP50 = percentile(firstHalfLatencies, 0.5);
    const secondHalfP50 = percentile(secondHalfLatencies, 0.5);
    const firstHalfP99 = percentile(firstHalfLatencies, 0.99);
    const secondHalfP99 = percentile(secondHalfLatencies, 0.99);
    const tailDriftRatio = firstHalfP99 > 0 ? Number((secondHalfP99 / firstHalfP99).toFixed(3)) : 0;
    return {
      phase: label,
      gateway_nodes: gatewayNodes,
      redis_enabled: Boolean(redisUrl),
      concurrency,
      completed,
      errors,
      ...(sampleErrors.length ? { sample_errors: sampleErrors } : {}),
      elapsed_sec: Number(elapsedSec.toFixed(3)),
      rps: Number((completed / elapsedSec).toFixed(1)),
      p50_ms: percentile(latencies, 0.5),
      p95_ms: percentile(latencies, 0.95),
      p99_ms: percentile(latencies, 0.99),
      first_half_p50_ms: firstHalfP50,
      second_half_p50_ms: secondHalfP50,
      first_half_p99_ms: firstHalfP99,
      second_half_p99_ms: secondHalfP99,
      tail_drift_ratio: tailDriftRatio,
      wal_bytes_per_req: completed > 0 ? Number((walAfter - walBefore) / BigInt(completed)) : 0,
      combined_gw_rss_mb_before: rssBefore,
      combined_gw_rss_mb_after: rssAfter,
    };
  }

  async function runFixedCountLoad(
    label: string,
    model: string,
    keyPool: string[],
    concurrency: number,
    totalRequests: number,
    stream: boolean,
  ) {
    let completed = 0;
    let errors = 0;
    const sampleErrors: string[] = [];
    const payload = Buffer.from(
      JSON.stringify({
        model,
        stream,
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 32,
      }),
    );
    const rawByTargetKey = fastClient
      ? targets.map((t) => keyPool.map((k) => buildPostRequest(t, k, payload)))
      : null;
    const latencies: number[] = [];
    const walBefore = await walLsnBytes();
    const rssBefore = await readCombinedGatewayRss();
    const started = performance.now();
    let cursor = 0;

    async function worker(workerIdx: number) {
      const targetIdx = workerIdx % ports.length;
      while (true) {
        const idx = cursor++;
        if (idx >= totalRequests) break;
        const keyIdx = idx % keyPool.length;
        const t0 = performance.now();
        const result = fastClient
          ? await fastClient.sendRaw(targetIdx, rawByTargetKey![targetIdx]![keyIdx]!, stream)
          : await postJsonKeepAlive(agent, ports[targetIdx]!, keyPool[keyIdx]!, payload, stream);
        if (result.ok) completed++;
        else {
          errors++;
          if (sampleErrors.length < 5)
            sampleErrors.push(`${result.status} ${result.errText ?? ""}`);
        }
        latencies.push(performance.now() - t0);
      }
    }

    await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
    const elapsedSec = (performance.now() - started) / 1000;
    const walAfter = await walLsnBytes();
    const rssAfter = await readCombinedGatewayRss();
    latencies.sort((a, b) => a - b);
    return {
      phase: label,
      gateway_nodes: gatewayNodes,
      redis_enabled: Boolean(redisUrl),
      concurrency,
      completed,
      errors,
      ...(sampleErrors.length ? { sample_errors: sampleErrors } : {}),
      elapsed_sec: Number(elapsedSec.toFixed(3)),
      rps: Number((completed / elapsedSec).toFixed(1)),
      p50_ms: percentile(latencies, 0.5),
      p95_ms: percentile(latencies, 0.95),
      p99_ms: percentile(latencies, 0.99),
      wal_bytes_per_req: completed > 0 ? Number((walAfter - walBefore) / BigInt(completed)) : 0,
      combined_gw_rss_mb_before: rssBefore,
      combined_gw_rss_mb_after: rssAfter,
    };
  }

  async function runLimitPhases() {
    if (warmLimitSockets) {
      const target = Math.ceil(Math.max(...limitConcurrency) / ports.length);
      if (fastClient) await fastClient.warm(target);
      else await Promise.all(ports.map((port) => warmHttpConnections(agent, port, target)));
    }
    const results: Awaited<ReturnType<typeof runTimedLoad>>[] = [];
    for (const concurrency of limitConcurrency) {
      results.push(
        await runTimedLoad(
          `${gatewayNodes}node_limit_${limitSeconds}s_json_${concurrency}c`,
          "bprod-fast",
          keys,
          concurrency,
          limitSeconds,
          false,
          { idempotency, hotWalletShare },
        ),
      );
    }
    return results;
  }

  return { runFixedCountLoad, runLimitPhases, runTimedLoad };
}
