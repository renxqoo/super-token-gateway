import type {
  RateLimitHeaderState,
  RateLimitInfo,
  RateLimitKind,
  RateLimitScope,
} from "./types.ts";

export const RL_WINDOW_MS = 60_000;

export type SlidingWindowEval =
  | {
      readonly allowed: true;
      readonly limit: number;
      readonly remaining: number;
      readonly resetMs: number;
    }
  | {
      readonly allowed: false;
      readonly limit: number;
      readonly remaining: 0;
      readonly retryAfterMs: number;
      readonly resetMs: number;
      readonly singleExceeds: boolean;
    };

export function evaluateSlidingWindow(
  prevCount: bigint,
  curCount: bigint,
  delta: bigint,
  limit: bigint,
  nowMs: number,
): SlidingWindowEval {
  const w = BigInt(RL_WINDOW_MS);
  const elapsed = BigInt(((nowMs % RL_WINDOW_MS) + RL_WINDOW_MS) % RL_WINDOW_MS);
  const remW = w - elapsed;
  const limNum = Number(limit);
  if (delta > limit) {
    return {
      allowed: false,
      limit: limNum,
      remaining: 0,
      retryAfterMs: RL_WINDOW_MS,
      resetMs: RL_WINDOW_MS,
      singleExceeds: true,
    };
  }
  const lhs = prevCount * remW + (curCount + delta) * w;
  const rhs = limit * w;
  if (lhs <= rhs) {
    const remaining = Number((rhs - lhs) / w);
    let resetMs = Number(remW);
    if (remaining === 0) {
      const next = evaluateSlidingWindow(prevCount, curCount + delta, 1n, limit, nowMs);
      resetMs = next.allowed ? Number(remW) : next.retryAfterMs;
    }
    return { allowed: true, limit: limNum, remaining, resetMs };
  }
  let retryAfterMs: number;
  if (curCount + delta <= limit && prevCount > 0n) {
    const num = prevCount * remW - (limit - curCount - delta) * w;
    retryAfterMs = Math.max(1, Number((num + prevCount - 1n) / prevCount));
  } else {
    const denom = curCount > 0n ? curCount : 1n;
    const num = (curCount + delta - limit) * w;
    retryAfterMs = Number(remW) + Math.max(1, Number((num + denom - 1n) / denom));
  }
  return {
    allowed: false,
    limit: limNum,
    remaining: 0,
    retryAfterMs,
    resetMs: retryAfterMs,
    singleExceeds: false,
  };
}

export function pickTightestHeader(
  current: RateLimitHeaderState | undefined,
  candidate: RateLimitHeaderState,
): RateLimitHeaderState {
  if (!current) return candidate;
  if (candidate.remaining < current.remaining) return candidate;
  if (candidate.remaining === current.remaining && candidate.limit < current.limit) {
    return candidate;
  }
  return current;
}

export function formatRateLimitResetDuration(resetMs: number): string {
  const clamped = Math.max(0, Math.trunc(resetMs));
  if (clamped < 1_000) return `${clamped}ms`;
  if (clamped % 1_000 === 0) return `${clamped / 1_000}s`;
  const tenths = Math.round(clamped / 100);
  if (tenths % 10 === 0) return `${tenths / 10}s`;
  return `${(tenths / 10).toFixed(1)}s`;
}

export function parseRateLimitPayload(raw: unknown, isReject: boolean): RateLimitInfo | undefined {
  if (typeof raw !== "string" || raw.length === 0) return undefined;
  const parts = raw.split("|");
  if (!isReject) {
    if (parts.length < 6) return undefined;
    const reqLim = Number(parts[0]);
    const reqRem = Number(parts[1]);
    const reqRst = Number(parts[2]);
    const tokLim = Number(parts[3]);
    const tokRem = Number(parts[4]);
    const tokRst = Number(parts[5]);
    const info: {
      requests?: RateLimitHeaderState;
      tokens?: RateLimitHeaderState;
    } = {};
    if (reqLim > 0) info.requests = { limit: reqLim, remaining: reqRem, resetMs: reqRst };
    if (tokLim > 0) info.tokens = { limit: tokLim, remaining: tokRem, resetMs: tokRst };
    return info.requests || info.tokens ? info : undefined;
  }
  if (parts.length < 11) return undefined;
  const scope = parts[0] as RateLimitScope;
  const limitKind = parts[1] as RateLimitKind;
  const limitValue = Number(parts[2]);
  const retryAfterMs = Number(parts[3]);
  const singleRequestExceedsLimit = parts[4] === "1";
  const reqLim = Number(parts[5]);
  const reqRem = Number(parts[6]);
  const reqRst = Number(parts[7]);
  const tokLim = Number(parts[8]);
  const tokRem = Number(parts[9]);
  const tokRst = Number(parts[10]);
  return {
    scope,
    limitKind,
    limitValue,
    retryAfterMs,
    ...(singleRequestExceedsLimit ? { singleRequestExceedsLimit: true } : {}),
    ...(reqLim > 0 ? { requests: { limit: reqLim, remaining: reqRem, resetMs: reqRst } } : {}),
    ...(tokLim > 0 ? { tokens: { limit: tokLim, remaining: tokRem, resetMs: tokRst } } : {}),
  };
}

export const LUA_RL_HELPERS = `local function rl_eval(prev, cur, delta, lim, elapsed)
  local w = 60000
  local rem_w = w - elapsed
  if delta > lim then return false, 0, w, true end
  local lhs = prev * rem_w + (cur + delta) * w
  local rhs = lim * w
  if lhs <= rhs then
    local rem = math.floor((rhs - lhs) / w)
    local rst = rem_w
    if rem == 0 then
      local ncur = cur + delta
      if ncur + 1 <= lim and prev > 0 then
        local num = prev * rem_w - (lim - ncur - 1) * w
        rst = math.max(1, math.ceil(num / prev))
      elseif ncur > 0 then
        local num = (ncur + 1 - lim) * w
        rst = rem_w + math.max(1, math.ceil(num / ncur))
      end
    end
    return true, rem, rst, false
  end
  local retry
  if cur + delta <= lim and prev > 0 then
    local num = prev * rem_w - (lim - cur - delta) * w
    retry = math.max(1, math.ceil(num / prev))
  else
    local denom = cur > 0 and cur or 1
    local num = (cur + delta - lim) * w
    retry = rem_w + math.max(1, math.ceil(num / denom))
  end
  return false, 0, retry, false
end
local function pick_tight(cl, cr, ct, nl, nr, nt)
  if nl <= 0 then return cl, cr, ct end
  if cl <= 0 or nr < cr or (nr == cr and nl < cl) then return nl, nr, nt end
  return cl, cr, ct
end
local function rl_adj_key(k, d)
  if d == 0 then return end
  if redis.call('EXISTS', k) == 1 then
    local v = redis.call('INCRBY', k, fmt(d))
    if v < 0 then redis.call('SET', k, '0', 'KEEPTTL') end
  end
end
local function rl_adj_mask(p, oid, kid, mid, tb, d, mask)
  if mask <= 0 or d == 0 or tb == '' then return end
  if mask % 2 == 1 then rl_adj_key(p .. ':rl:tpm:org:' .. oid .. ':' .. tb, d) end
  if math.floor(mask / 2) % 2 == 1 and kid ~= '' then rl_adj_key(p .. ':rl:tpm:' .. kid .. ':' .. tb, d) end
  if math.floor(mask / 4) % 2 == 1 and mid ~= '' then rl_adj_key(p .. ':rl:tpm:om:' .. oid .. ':' .. mid .. ':' .. tb, d) end
  if math.floor(mask / 8) % 2 == 1 and kid ~= '' and mid ~= '' then rl_adj_key(p .. ':rl:tpm:km:' .. kid .. ':' .. mid .. ':' .. tb, d) end
end`;
