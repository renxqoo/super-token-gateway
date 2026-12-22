const LUA_COMMON = `local function fmt(n) return n == 0 and '0' or string.format('%.0f', n) end
local function now_ms() local t = redis.call('TIME'); return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000) end
local function decr_h(k, f, d) if redis.call('EXISTS', k) == 0 then return end; local v = tonumber(redis.call('HGET', k, f) or '0') - d; redis.call('HSET', k, f, fmt(v < 0 and 0 or v)) end
local function parse_meta(m)
  local a, k, w, gw, ts, mu = string.match(m, '^([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)$')
  if a then return a, k, w, gw, ts, mu end
  a, k, w, gw, ts = string.match(m, '^([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)$')
  if a then return a, k, w, gw, ts, '' end
  return nil
end
local function rel_meta(p, ok, oid, m)
  local a, k, w, _, _, mu = parse_meta(m); if not a then return '', '', '' end
  local n = tonumber(a) or 0; decr_h(ok, 'reserved_atoms', n); decr_h(ok, 'inflight', 1)
  if k ~= '' then
    local ck = p .. ':conc:key:' .. k; local c = tonumber(redis.call('GET', ck) or '0') - 1
    if c <= 0 then redis.call('DEL', ck) else redis.call('SET', ck, fmt(c)) end
    if w ~= '' then decr_h(p .. ':quota:key:' .. k .. ':' .. w, 'reserved_atoms', n) end
  end
  if mu ~= '' then decr_h(p .. ':quota:member:' .. oid .. ':' .. mu, 'reserved_atoms', n) end
  return k, w, mu
end
local function upd_org(ok, av, ver, asof, frz, nexp)
  if redis.call('EXISTS', ok) == 0 then redis.call('HSET', ok, 'avail_atoms', av, 'reserved_atoms', '0', 'balance_version', fmt(ver), 'hydrated_as_of_ms', fmt(asof), 'frozen_debt', frz, 'next_expiry_ms', nexp, 'inflight', '0'); return 1 end
  local c = redis.call('HMGET', ok, 'balance_version', 'hydrated_as_of_ms')
  local cv, ca = tonumber(c[1] or '-1'), tonumber(c[2] or '-1')
  if ver > cv or (ver == cv and asof > ca) then redis.call('HSET', ok, 'avail_atoms', av, 'balance_version', fmt(ver), 'hydrated_as_of_ms', fmt(asof), 'frozen_debt', frz, 'next_expiry_ms', nexp); return 1 end
  return 0
end
local function upd_key(kk, sp, ver, exp)
  if redis.call('EXISTS', kk) == 0 then redis.call('HSET', kk, 'spent_atoms', sp, 'reserved_atoms', '0', 'spend_version', fmt(ver)); if exp > 0 then redis.call('EXPIREAT', kk, exp) end; return 1 end
  if ver > tonumber(redis.call('HGET', kk, 'spend_version') or '-1') then redis.call('HSET', kk, 'spent_atoms', sp, 'spend_version', fmt(ver)); if exp > 0 then redis.call('EXPIREAT', kk, exp) end; return 1 end
  return 0
end
local function upd_member(mk, al, sp, ver, exp, rev)
  if redis.call('EXISTS', mk) == 0 then redis.call('HSET', mk, 'allocated_atoms', al, 'spent_atoms', sp, 'reserved_atoms', '0', 'allocation_version', fmt(ver), 'expires_at_ms', exp, 'revoked', rev); return 1 end
  local cur = redis.call('HMGET', mk, 'allocation_version', 'revoked')
  local cv, crev = tonumber(cur[1] or '-1'), tonumber(cur[2] or '0')
  if ver > cv or (ver == cv and tonumber(rev) == 1 and crev == 0) then redis.call('HSET', mk, 'allocated_atoms', al, 'spent_atoms', sp, 'allocation_version', fmt(ver), 'expires_at_ms', exp, 'revoked', rev); return 1 end
  return 0
end`;

const RESERVE_SCRIPT = `${LUA_COMMON}
local function ymd(ds)
  local z = ds + 719468; local era = math.floor(z / 146097); local doe = z - era * 146097
  local yoe = math.floor((doe - math.floor(doe / 1460) + math.floor(doe / 36524) - math.floor(doe / 146096)) / 365)
  local doy = doe - (365 * yoe + math.floor(yoe / 4) - math.floor(yoe / 100))
  local mp = math.floor((5 * doy + 2) / 153); local m = mp < 10 and (mp + 3) or (mp - 9)
  return yoe + era * 400 + (m <= 2 and 1 or 0), m, doy - math.floor((153 * mp + 2) / 5) + 1
end
local function ymd_days(y, m, d)
  if m <= 2 then y = y - 1 end; local era = math.floor(y / 400); local yoe = y - era * 400
  local doy = math.floor((153 * (m > 2 and (m - 3) or (m + 9)) + 2) / 5) + d - 1
  return era * 146097 + yoe * 365 + math.floor(yoe / 4) - math.floor(yoe / 100) + doy - 719468
end
local ok, hmk, hek, aok, ek, rk = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6]
local p, oid, rid, kid, gw = ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5]
local mest, mbal, ttl, omc, kmc, rpm, tpm, tok, ksl, wk, wexp, wm, mu = tonumber(ARGV[6]), tonumber(ARGV[7]), tonumber(ARGV[8]), tonumber(ARGV[9]), tonumber(ARGV[10]), tonumber(ARGV[11]), tonumber(ARGV[12]), tonumber(ARGV[13]), tonumber(ARGV[14]), ARGV[15], tonumber(ARGV[16]), ARGV[17] or '', ARGV[18] or ''
local now, ep = now_ms(), tonumber(redis.call('GET', ek) or '0')
if rk ~= '' and redis.call('EXISTS', rk) == 1 then return {'REJECT', 'KEY_REVOKED', fmt(now), fmt(ep), '0'} end
local ex = redis.call('ZRANGEBYSCORE', hek, '-inf', now, 'LIMIT', 0, 64)
for i = 1, #ex do local m = redis.call('HGET', hmk, ex[i]); redis.call('ZREM', hek, ex[i]); if m and redis.call('HDEL', hmk, ex[i]) == 1 then rel_meta(p, ok, oid, m) end end
if #ex > 0 and redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid) end
if redis.call('EXISTS', ok) == 0 then return {'CACHE_MISS', '', fmt(now), fmt(ep), '0'} end
local f = redis.call('HMGET', ok, 'avail_atoms', 'reserved_atoms', 'balance_version', 'frozen_debt', 'next_expiry_ms', 'inflight')
local av, res, ver, frz, nexp, inf = tonumber(f[1] or '0'), tonumber(f[2] or '0'), tonumber(f[3] or '0'), tonumber(f[4] or '0'), tonumber(f[5] or '0'), tonumber(f[6] or '0')
if frz == 1 then return {'REJECT', 'FROZEN_DEBT', fmt(now), fmt(ep), fmt(ver)} end
if nexp > 0 and now >= nexp then return {'STALE_EXPIRY', '', fmt(now), fmt(ep), fmt(ver)} end
if redis.call('HEXISTS', hmk, rid) == 1 then return {'REJECT', 'DUPLICATE_REQUEST', fmt(now), fmt(ep), fmt(ver)} end
if omc > 0 and inf + 1 > omc then return {'REJECT', 'ORG_CONCURRENCY_LIMIT', fmt(now), fmt(ep), fmt(ver)} end
local kck = kid ~= '' and (p .. ':conc:key:' .. kid) or ''
if kid ~= '' and kmc > 0 and tonumber(redis.call('GET', kck) or '0') + 1 > kmc then return {'REJECT', 'KEY_CONCURRENCY_LIMIT', fmt(now), fmt(ep), fmt(ver)} end
local crk, ctk = '', ''
if kid ~= '' and (rpm > 0 or (tpm > 0 and tok > 0)) then
  local b, pw = math.floor(now / 60000), 1 - ((now % 60000) / 60000)
  if rpm > 0 then crk = p .. ':rl:rpm:' .. kid .. ':' .. fmt(b); if tonumber(redis.call('GET', p .. ':rl:rpm:' .. kid .. ':' .. fmt(b - 1)) or '0') * pw + tonumber(redis.call('GET', crk) or '0') + 1 > rpm then return {'REJECT', 'RATE_LIMIT_RPM', fmt(now), fmt(ep), fmt(ver)} end end
  if tpm > 0 and tok > 0 then ctk = p .. ':rl:tpm:' .. kid .. ':' .. fmt(b); if tonumber(redis.call('GET', p .. ':rl:tpm:' .. kid .. ':' .. fmt(b - 1)) or '0') * pw + tonumber(redis.call('GET', ctk) or '0') + tok > tpm then return {'REJECT', 'RATE_LIMIT_TPM', fmt(now), fmt(ep), fmt(ver)} end end
end
if (av - res) < (mbal > mest and mbal or mest) then return {'REJECT', 'INSUFFICIENT_BALANCE', fmt(now), fmt(ep), fmt(ver)} end
local kqk, mwk = '', ''
if ksl >= 0 and kid ~= '' then
  if wk == '' then
    if wm == 'LIFETIME' then wk = 'LIFETIME'; wexp = 0
    else
      local ds = math.floor(now / 86400000); local y, mo, dy = ymd(ds)
      if wm == 'DAILY' then wk = string.format('%04d-%02d-%02d', y, mo, dy); wexp = (ds + 3) * 86400
      elseif wm == 'MONTHLY' then wk = string.format('%04d-%02d', y, mo); wexp = (ymd_days(mo == 12 and (y + 1) or y, mo == 12 and 1 or (mo + 1), 1) + 2) * 86400 end
    end
  end
  kqk = p .. ':quota:key:' .. kid .. ':' .. wk
  if redis.call('EXISTS', kqk) == 0 then return {'KEY_CACHE_MISS', wk, fmt(now), fmt(ep), fmt(ver)} end
  local kf = redis.call('HMGET', kqk, 'spent_atoms', 'reserved_atoms')
  if tonumber(kf[1] or '0') + tonumber(kf[2] or '0') + mest > ksl then return {'REJECT', 'KEY_SPEND_LIMIT_EXCEEDED', fmt(now), fmt(ep), fmt(ver)} end
  mwk = wk
end
local mqk = ''
if mu ~= '' then
  mqk = p .. ':quota:member:' .. oid .. ':' .. mu
  if redis.call('EXISTS', mqk) == 0 then return {'MEMBER_CACHE_MISS', mu, fmt(now), fmt(ep), fmt(ver)} end
  local mf = redis.call('HMGET', mqk, 'allocated_atoms', 'spent_atoms', 'reserved_atoms', 'expires_at_ms', 'revoked')
  local mal, msp, mres, mexp, mrev = tonumber(mf[1] or '0'), tonumber(mf[2] or '0'), tonumber(mf[3] or '0'), tonumber(mf[4] or '0'), tonumber(mf[5] or '0')
  if mrev == 1 or (mexp > 0 and now >= mexp) or (mal - msp - mres) < mest then return {'REJECT', 'MEMBER_ALLOCATION_EXCEEDED', fmt(now), fmt(ep), fmt(ver)} end
end
redis.call('HSET', hmk, rid, fmt(mest) .. '|' .. kid .. '|' .. mwk .. '|' .. gw .. '|' .. fmt(now) .. '|' .. mu)
redis.call('ZADD', hek, now + ttl, rid); redis.call('SADD', aok, oid)
redis.call('HINCRBY', ok, 'reserved_atoms', fmt(mest)); redis.call('HINCRBY', ok, 'inflight', 1)
if kid ~= '' then redis.call('INCR', kck) end
if kqk ~= '' then redis.call('HINCRBY', kqk, 'reserved_atoms', fmt(mest)); if wexp > 0 then redis.call('EXPIREAT', kqk, wexp) end end
if mqk ~= '' then redis.call('HINCRBY', mqk, 'reserved_atoms', fmt(mest)) end
if crk ~= '' then redis.call('INCRBY', crk, 1); redis.call('EXPIRE', crk, 125) end
if ctk ~= '' then redis.call('INCRBY', ctk, fmt(tok)); redis.call('EXPIRE', ctk, 125) end
return {'OK', mwk, fmt(now), fmt(ep), fmt(ver)}`;

const TOP_UP_HOLD_SCRIPT = `${LUA_COMMON}
local ok, hmk = KEYS[1], KEYS[2]
local p, oid, rid, delta, mbal, ksl = ARGV[1], ARGV[2], ARGV[3], tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6])
if redis.call('EXISTS', ok) == 0 then return {'REJECT', 'ORG_UNHYDRATED'} end
local m = redis.call('HGET', hmk, rid)
if not m then return {'REJECT', 'HOLD_NOT_FOUND'} end
local a, k, w, gw, ts, mu = parse_meta(m)
if not a then return {'REJECT', 'HOLD_NOT_FOUND'} end
local cur = tonumber(a) or 0
if delta <= 0 then return {'OK', fmt(cur)} end
local now = now_ms()
local f = redis.call('HMGET', ok, 'avail_atoms', 'reserved_atoms', 'frozen_debt', 'next_expiry_ms')
local av, res, frz, nexp = tonumber(f[1] or '0'), tonumber(f[2] or '0'), tonumber(f[3] or '0'), tonumber(f[4] or '0')
if frz == 1 then return {'REJECT', 'FROZEN_DEBT'} end
if nexp > 0 and now >= nexp then return {'REJECT', 'STALE_EXPIRY'} end
if (av - res - mbal) < delta then return {'REJECT', 'INSUFFICIENT_BALANCE'} end
local kqk = ''
if k ~= '' and w ~= '' then
  kqk = p .. ':quota:key:' .. k .. ':' .. w
  if redis.call('EXISTS', kqk) == 0 then return {'REJECT', 'KEY_UNHYDRATED'} end
  if ksl >= 0 then
    local kf = redis.call('HMGET', kqk, 'spent_atoms', 'reserved_atoms')
    if tonumber(kf[1] or '0') + tonumber(kf[2] or '0') + delta > ksl then return {'REJECT', 'KEY_SPEND_LIMIT_EXCEEDED'} end
  end
elseif ksl >= 0 and k ~= '' then
  return {'REJECT', 'KEY_UNHYDRATED'}
end
local mqk = ''
if mu ~= '' then
  mqk = p .. ':quota:member:' .. oid .. ':' .. mu
  if redis.call('EXISTS', mqk) == 0 then return {'REJECT', 'MEMBER_UNHYDRATED'} end
  local mf = redis.call('HMGET', mqk, 'allocated_atoms', 'spent_atoms', 'reserved_atoms', 'expires_at_ms', 'revoked')
  local mal, msp, mres, mexp, mrev = tonumber(mf[1] or '0'), tonumber(mf[2] or '0'), tonumber(mf[3] or '0'), tonumber(mf[4] or '0'), tonumber(mf[5] or '0')
  if mrev == 1 or (mexp > 0 and now >= mexp) or (mal - msp - mres) < delta then return {'REJECT', 'MEMBER_ALLOCATION_EXCEEDED'} end
end
local nh = cur + delta
redis.call('HSET', hmk, rid, fmt(nh) .. '|' .. k .. '|' .. w .. '|' .. gw .. '|' .. ts .. '|' .. mu)
redis.call('HINCRBY', ok, 'reserved_atoms', fmt(delta))
if kqk ~= '' then redis.call('HINCRBY', kqk, 'reserved_atoms', fmt(delta)) end
if mqk ~= '' then redis.call('HINCRBY', mqk, 'reserved_atoms', fmt(delta)) end
return {'OK', fmt(nh)}`;

const RENEW_HOLD_SCRIPT = `${LUA_COMMON}
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 1 then redis.call('ZADD', KEYS[2], now_ms() + tonumber(ARGV[2]), ARGV[1]); return 1 end
return 0`;

const RELEASE_HOLD_SCRIPT = `${LUA_COMMON}
local ok, hmk, hek, aok = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local m, rel = redis.call('HGET', hmk, ARGV[3]), 0; redis.call('ZREM', hek, ARGV[3])
if m and redis.call('HDEL', hmk, ARGV[3]) == 1 then rel_meta(ARGV[1], ok, ARGV[2], m); rel = 1 end
if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, ARGV[2]) end
return rel`;

const SYNC_SETTLE_SCRIPT = `${LUA_COMMON}
local ok, hmk, hek, aok = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local p, oid, rid = ARGV[1], ARGV[2], ARGV[3]
local rel, mkid, mwk, mmu = 0, '', '', ''
if rid ~= '' then
  local m = redis.call('HGET', hmk, rid); redis.call('ZREM', hek, rid)
  if m and redis.call('HDEL', hmk, rid) == 1 then mkid, mwk, mmu = rel_meta(p, ok, oid, m); rel = 1 end
  if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid) end
end
local ou = upd_org(ok, ARGV[4], tonumber(ARGV[5]), tonumber(ARGV[6]), ARGV[7], ARGV[8])
local ku, uk, uw, kver = 0, (ARGV[9] ~= '' and ARGV[9] or mkid), (ARGV[10] ~= '' and ARGV[10] or mwk), tonumber(ARGV[12])
if uk ~= '' and uw ~= '' and kver >= 0 then ku = upd_key(p .. ':quota:key:' .. uk .. ':' .. uw, ARGV[11], kver, tonumber(ARGV[13])) end
local mu_upd, umu, mver = 0, ((ARGV[14] and ARGV[14] ~= '') and ARGV[14] or mmu), tonumber(ARGV[17] or '-1')
if umu ~= '' and mver >= 0 then mu_upd = upd_member(p .. ':quota:member:' .. oid .. ':' .. umu, ARGV[15], ARGV[16], mver, ARGV[18], ARGV[19]) end
return {rel, ou, ku, mu_upd}`;

const HYDRATE_IF_NEWER_SCRIPT = `${LUA_COMMON}
return upd_org(KEYS[1], ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4], ARGV[5])`;

const HYDRATE_KEY_IF_NEWER_SCRIPT = `${LUA_COMMON}
return upd_key(KEYS[1], ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]))`;

const HYDRATE_MEMBER_IF_NEWER_SCRIPT = `${LUA_COMMON}
return upd_member(KEYS[1], ARGV[1], ARGV[2], tonumber(ARGV[3]), ARGV[4], ARGV[5])`;

const SYNC_MEMBER_ALLOCATION_SCRIPT = `${LUA_COMMON}
return upd_member(KEYS[1], ARGV[1], ARGV[2], tonumber(ARGV[3]), ARGV[4], ARGV[5])`;

const SWEEP_EXPIRED_SCRIPT = `${LUA_COMMON}
local ok, hmk, hek, aok = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local p, oid, grace, now, swept = ARGV[1], ARGV[2], tonumber(ARGV[3] or '15000'), now_ms(), 0
local ex = redis.call('ZRANGEBYSCORE', hek, '-inf', now)
for i = 1, #ex do local m = redis.call('HGET', hmk, ex[i]); redis.call('ZREM', hek, ex[i]); if m and redis.call('HDEL', hmk, ex[i]) == 1 then rel_meta(p, ok, oid, m); swept = swept + 1 end end
local alive, entries = {}, redis.call('HGETALL', hmk)
for i = 1, #entries, 2 do
  local rid, m = entries[i], entries[i + 1]
  local _, _, _, gw, ts = parse_meta(m)
  local cr = tonumber(ts) or 0
  if gw and gw ~= '' and (now - cr) >= grace then
    if alive[gw] == nil then alive[gw] = redis.call('EXISTS', p .. ':gw:alive:' .. gw) == 1 end
    if not alive[gw] then redis.call('ZREM', hek, rid); if redis.call('HDEL', hmk, rid) == 1 then rel_meta(p, ok, oid, m); swept = swept + 1 end end
  end
end
if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid); redis.call('DEL', hek) end
return swept`;

export type BillingLuaScriptName =
  | "RESERVE"
  | "TOP_UP_HOLD"
  | "RENEW_HOLD"
  | "RELEASE_HOLD"
  | "SYNC_SETTLE"
  | "HYDRATE_IF_NEWER"
  | "HYDRATE_KEY_IF_NEWER"
  | "HYDRATE_MEMBER_IF_NEWER"
  | "SYNC_MEMBER_ALLOCATION"
  | "SWEEP_EXPIRED";
export type BillingLuaScriptDef = {
  readonly name: BillingLuaScriptName;
  readonly source: string;
  readonly sha1: string;
};
const mk = (name: BillingLuaScriptName, src: string): BillingLuaScriptDef => {
  const source = src.trim();
  return { name, source, sha1: new Bun.CryptoHasher("sha1").update(source).digest("hex") };
};
export const BILLING_LUA_SCRIPTS: Record<BillingLuaScriptName, BillingLuaScriptDef> = {
  RESERVE: mk("RESERVE", RESERVE_SCRIPT),
  TOP_UP_HOLD: mk("TOP_UP_HOLD", TOP_UP_HOLD_SCRIPT),
  RENEW_HOLD: mk("RENEW_HOLD", RENEW_HOLD_SCRIPT),
  RELEASE_HOLD: mk("RELEASE_HOLD", RELEASE_HOLD_SCRIPT),
  SYNC_SETTLE: mk("SYNC_SETTLE", SYNC_SETTLE_SCRIPT),
  HYDRATE_IF_NEWER: mk("HYDRATE_IF_NEWER", HYDRATE_IF_NEWER_SCRIPT),
  HYDRATE_KEY_IF_NEWER: mk("HYDRATE_KEY_IF_NEWER", HYDRATE_KEY_IF_NEWER_SCRIPT),
  HYDRATE_MEMBER_IF_NEWER: mk("HYDRATE_MEMBER_IF_NEWER", HYDRATE_MEMBER_IF_NEWER_SCRIPT),
  SYNC_MEMBER_ALLOCATION: mk("SYNC_MEMBER_ALLOCATION", SYNC_MEMBER_ALLOCATION_SCRIPT),
  SWEEP_EXPIRED: mk("SWEEP_EXPIRED", SWEEP_EXPIRED_SCRIPT),
};
