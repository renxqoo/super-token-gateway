import { parseProviderJson, readProviderTokenCount, type UpstreamRequestPlan } from "@gateway/ai";
import { readBounded } from "@gateway/contracts";
import type { ChannelRecord } from "@gateway/ledger";
import { channelSigner } from "./ai.ts";
import { utf8FatalDecoder } from "./body.ts";
import type { ProxyDependencies } from "./types.ts";

type CounterDependencies = Pick<
  ProxyDependencies,
  "cluster" | "config" | "snapshot" | "transport" | "vertexTokens"
>;

function reserveProviderCount(
  deps: CounterDependencies,
  channel: ChannelRecord,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  return new Promise<(() => void) | undefined>((resolve, reject) => {
    const cancel = () => resolve(undefined);
    signal.addEventListener("abort", cancel, { once: true });
    void deps.cluster
      .acquireRateLimit(
        `token-count:${channel.id}`,
        {
          rpm: channel.rpm,
          concurrency: Math.min(channel.concurrency, 4),
          tpm: Number.MAX_SAFE_INTEGER,
        },
        1,
        deps.config.holdTtlMs,
      )
      .then(
        (result) => {
          signal.removeEventListener("abort", cancel);
          if (result.ok && signal.aborted) result.release();
          resolve(result.ok && !signal.aborted ? result.release : undefined);
        },
        (error) => {
          signal.removeEventListener("abort", cancel);
          reject(error);
        },
      );
  });
}

export async function countProviderInput(
  deps: CounterDependencies,
  channel: ChannelRecord,
  prepared: UpstreamRequestPlan,
  signal: AbortSignal,
): Promise<number | undefined> {
  const plan = prepared.tokenCount;
  if (!plan || Buffer.byteLength(plan.body) > deps.config.maxBodyBytes) return undefined;
  const abort = AbortSignal.any([signal, AbortSignal.timeout(plan.timeoutMs)]);
  let release: (() => void) | undefined;
  try {
    release = await reserveProviderCount(deps, channel, abort);
    signal.throwIfAborted();
    if (!release) return undefined;
    abort.throwIfAborted();
    const url = new URL(plan.url);
    const headers = new Headers(plan.headers);
    const body = new TextEncoder().encode(plan.body);
    const signer = channelSigner(
      channel,
      deps.snapshot.decryptChannelSecret(channel),
      deps.vertexTokens,
    );
    await signer.sign(prepared.resolvedProvider.config.auth, { url, headers, body }, abort);
    abort.throwIfAborted();
    const response = await deps.transport.fetch(
      url,
      { method: "POST", headers, body, signal: abort, redirect: "manual" },
      deps.config.allowPrivateUpstreams,
      deps.config.privateUpstreamCidrs,
    );
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const bytes = await readBounded(response.body, 16 * 1024, abort);
    return readProviderTokenCount(
      parseProviderJson(utf8FatalDecoder.decode(bytes)),
      plan.inputTokensPath,
    );
  } catch {
    signal.throwIfAborted();
    return undefined;
  } finally {
    release?.();
  }
}
