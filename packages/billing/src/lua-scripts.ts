import {
  LUA_COMMON,
  LUA_DATE_HELPERS,
  RENEW_HOLD_BATCH_SCRIPT,
  RESERVE_BATCH_SCRIPT,
  SYNC_SETTLE_BATCH_SCRIPT,
} from "./lua-scripts-batch.ts";
import {
  ACQUIRE_ESCROW_LEASE_SCRIPT,
  SHRINK_ESCROW_LEASE_SCRIPT,
  SYNC_SETTLE_ESCROW_SCRIPT,
} from "./lua-scripts-lease.ts";

const RESERVE_SCRIPT = `${LUA_COMMON}
${LUA_DATE_HELPERS}
local ok, hmk, hek, aok, ek, rk = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6]
local p, oid, rid, kid, gw = ARGV[1], ARGV[2], ARGV[3], ARGV[4], ARGV[5]
local mest, mbal, ttl, omc, kmc, rpm, tpm, tok, ksl, wk, wexp, wm, mu = tonumber(ARGV[6]), tonumber(ARGV[7]), tonumber(ARGV[8]), tonumber(ARGV[9]), tonumber(ARGV[10]), tonumber(ARGV[11]), tonumber(ARGV[12]), tonumber(ARGV[13]), tonumber(ARGV[14]), ARGV[15], tonumber(ARGV[16]), ARGV[17] or '', ARGV[18] or ''
local mid = ARGV[19] or ''
local orpm, otpm = tonumber(ARGV[20] or '0'), tonumber(ARGV[21] or '0')
local ommc, omrpm, omtpm = tonumber(ARGV[22] or '0'), tonumber(ARGV[23] or '0'), tonumber(ARGV[24] or '0')
local kmmc, kmrpm, kmtpm = tonumber(ARGV[25] or '0'), tonumber(ARGV[26] or '0'), tonumber(ARGV[27] or '0')
local now, ep = now_ms(), tonumber(redis.call('GET', ek) or '0')
if rk ~= '' and redis.call('EXISTS', rk) == 1 then return {'REJECT', 'KEY_REVOKED', fmt(now), fmt(ep), '0'} end
local ex = redis.call('ZRANGEBYSCORE', hek, '-inf', now, 'LIMIT', 0, 64)
if #ex > 0 then
  local em = hmget_chunks(hmk, ex)
  call_chunks('ZREM', hek, ex, 1000)
  local dids, dms = {}, {}
  for i = 1, #ex do if em[i] ~= false then dids[#dids + 1] = ex[i]; dms[#dms + 1] = em[i] end end
  if #dids > 0 then call_chunks('HDEL', hmk, dids, 1000); rel_many(p, ok, oid, dms) end
  if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid) end
end
local f = redis.call('HMGET', ok, 'avail_atoms', 'reserved_atoms', 'balance_version', 'frozen_debt', 'next_expiry_ms', 'inflight')
if f[1] == false then return {'CACHE_MISS', '', fmt(now), fmt(ep), '0'} end
local av, res, ver, frz, nexp, inf = tonumber(f[1] or '0'), tonumber(f[2] or '0'), tonumber(f[3] or '0'), tonumber(f[4] or '0'), tonumber(f[5] or '0'), tonumber(f[6] or '0')
if frz == 1 then return {'REJECT', 'FROZEN_DEBT', fmt(now), fmt(ep), fmt(ver)} end
if nexp > 0 and now >= nexp then return {'STALE_EXPIRY', '', fmt(now), fmt(ep), fmt(ver)} end
if redis.call('HEXISTS', hmk, rid) == 1 then return {'REJECT', 'DUPLICATE_REQUEST', fmt(now), fmt(ep), fmt(ver)} end
if omc > 0 and inf + 1 > omc then return {'REJECT', 'ORG_CONCURRENCY_LIMIT', fmt(now), fmt(ep), fmt(ver), 'org|concurrency|' .. fmt(omc) .. '|1000|0|0|0|0|0|0|0'} end
local kck = (kid ~= '' and kmc > 0) and (p .. ':conc:key:' .. kid) or ''
if kck ~= '' and tonumber(redis.call('GET', kck) or '0') + 1 > kmc then return {'REJECT', 'KEY_CONCURRENCY_LIMIT', fmt(now), fmt(ep), fmt(ver), 'api_key|concurrency|' .. fmt(kmc) .. '|1000|0|0|0|0|0|0|0'} end
local omck = (mid ~= '' and ommc > 0) and (p .. ':conc:om:' .. oid .. ':' .. mid) or ''
if omck ~= '' and tonumber(redis.call('GET', omck) or '0') + 1 > ommc then return {'REJECT', 'ORG_MODEL_CONCURRENCY_LIMIT', fmt(now), fmt(ep), fmt(ver), 'org_model|concurrency|' .. fmt(ommc) .. '|1000|0|0|0|0|0|0|0'} end
local kmck = (kid ~= '' and mid ~= '' and kmmc > 0) and (p .. ':conc:km:' .. kid .. ':' .. mid) or ''
if kmck ~= '' and tonumber(redis.call('GET', kmck) or '0') + 1 > kmmc then return {'REJECT', 'KEY_MODEL_CONCURRENCY_LIMIT', fmt(now), fmt(ep), fmt(ver), 'key_model|concurrency|' .. fmt(kmmc) .. '|1000|0|0|0|0|0|0|0'} end
local b, elapsed = math.floor(now / 60000), now % 60000
local bs, pbs = fmt(b), fmt(b - 1)
local req_l, req_r, req_t = 0, 0, 0
local tok_l, tok_r, tok_t = 0, 0, 0
local rpm_keys, tpm_keys = {}, {}
local tmask = 0
local rej_s, rej_l, rej_rt = '', 0, 0
local rchecks = {
  {orpm, p .. ':rl:rpm:org:' .. oid, 'org'},
  {kid ~= '' and rpm or 0, p .. ':rl:rpm:' .. kid, 'api_key'},
  {mid ~= '' and omrpm or 0, p .. ':rl:rpm:om:' .. oid .. ':' .. mid, 'org_model'},
  {(kid ~= '' and mid ~= '') and kmrpm or 0, p .. ':rl:rpm:km:' .. kid .. ':' .. mid, 'key_model'},
}
for c = 1, 4 do
  local lim, kp, sc = rchecks[c][1], rchecks[c][2], rchecks[c][3]
  if lim > 0 then
    local prev = tonumber(redis.call('GET', kp .. ':' .. pbs) or '0')
    local cur = tonumber(redis.call('GET', kp .. ':' .. bs) or '0')
    local pass, rem, rst = rl_eval(prev, cur, 1, lim, elapsed)
    if not pass then
      if rej_s == '' or rst > rej_rt then rej_s, rej_l, rej_rt = sc, lim, rst end
    else
      rpm_keys[#rpm_keys + 1] = kp .. ':' .. bs
      req_l, req_r, req_t = pick_tight(req_l, req_r, req_t, lim, rem, rst)
    end
  end
end
if rej_s ~= '' then return {'REJECT', 'RATE_LIMIT_RPM', fmt(now), fmt(ep), fmt(ver), rej_s .. '|rpm|' .. fmt(rej_l) .. '|' .. fmt(rej_rt) .. '|0|' .. fmt(rej_l) .. '|0|' .. fmt(rej_rt) .. '|0|0|0'} end
if tok > 0 then
  local trej_s, trej_l, trej_rt, trej_sg = '', 0, 0, false
  local tchecks = {
    {otpm, p .. ':rl:tpm:org:' .. oid, 'org', 1},
    {kid ~= '' and tpm or 0, p .. ':rl:tpm:' .. kid, 'api_key', 2},
    {mid ~= '' and omtpm or 0, p .. ':rl:tpm:om:' .. oid .. ':' .. mid, 'org_model', 4},
    {(kid ~= '' and mid ~= '') and kmtpm or 0, p .. ':rl:tpm:km:' .. kid .. ':' .. mid, 'key_model', 8},
  }
  for c = 1, 4 do
    local lim, kp, sc, bit = tchecks[c][1], tchecks[c][2], tchecks[c][3], tchecks[c][4]
    if lim > 0 then
      local prev = tonumber(redis.call('GET', kp .. ':' .. pbs) or '0')
      local cur = tonumber(redis.call('GET', kp .. ':' .. bs) or '0')
      local pass, rem, rst, sg = rl_eval(prev, cur, tok, lim, elapsed)
      if not pass then
        if trej_s == '' or rst > trej_rt then trej_s, trej_l, trej_rt, trej_sg = sc, lim, rst, sg end
      else
        tpm_keys[#tpm_keys + 1] = kp .. ':' .. bs
        tmask = tmask + bit
        tok_l, tok_r, tok_t = pick_tight(tok_l, tok_r, tok_t, lim, rem, rst)
      end
    end
  end
  if trej_s ~= '' then return {'REJECT', 'RATE_LIMIT_TPM', fmt(now), fmt(ep), fmt(ver), trej_s .. '|tpm|' .. fmt(trej_l) .. '|' .. fmt(trej_rt) .. '|' .. (trej_sg and '1' or '0') .. '|' .. fmt(req_l) .. '|' .. fmt(req_r) .. '|' .. fmt(req_t) .. '|' .. fmt(trej_l) .. '|0|' .. fmt(trej_rt)} end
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
  local kf = redis.call('HMGET', kqk, 'spent_atoms', 'reserved_atoms')
  if kf[1] == false then return {'KEY_CACHE_MISS', wk, fmt(now), fmt(ep), fmt(ver)} end
  if tonumber(kf[1] or '0') + tonumber(kf[2] or '0') + mest > ksl then return {'REJECT', 'KEY_SPEND_LIMIT_EXCEEDED', fmt(now), fmt(ep), fmt(ver)} end
  mwk = wk
end
local mqk = ''
if mu ~= '' then
  mqk = p .. ':quota:member:' .. oid .. ':' .. mu
  local mf = redis.call('HMGET', mqk, 'allocated_atoms', 'spent_atoms', 'reserved_atoms', 'expires_at_ms', 'revoked')
  if mf[1] == false then return {'MEMBER_CACHE_MISS', mu, fmt(now), fmt(ep), fmt(ver)} end
  local mal, msp, mres, mexp, mrev = tonumber(mf[1] or '0'), tonumber(mf[2] or '0'), tonumber(mf[3] or '0'), tonumber(mf[4] or '0'), tonumber(mf[5] or '0')
  if mrev == 1 or (mexp > 0 and now >= mexp) or (mal - msp - mres) < mest then return {'REJECT', 'MEMBER_ALLOCATION_EXCEEDED', fmt(now), fmt(ep), fmt(ver)} end
end
local kc_flag = kck ~= '' and '1' or '0'
local omc_flag = omck ~= '' and '1' or '0'
local kmc_flag = kmck ~= '' and '1' or '0'
local store_mid = (omc_flag == '1' or kmc_flag == '1' or tmask >= 4) and mid or ''
local meta_tail = (store_mid ~= '' or tmask > 0) and ('|' .. store_mid .. '|' .. omc_flag .. '|' .. kmc_flag .. '|' .. (tmask > 0 and bs or '') .. '|' .. (tmask > 0 and fmt(tok) or '0') .. '|' .. fmt(tmask)) or ''
redis.call('HSET', hmk, rid, fmt(mest) .. '|' .. kid .. '|' .. mwk .. '|' .. gw .. '|' .. fmt(now) .. '|' .. mu .. '|' .. kc_flag .. meta_tail)
redis.call('ZADD', hek, now + ttl, rid)
if inf == 0 then redis.call('SADD', aok, oid) end
if mest > 0 then redis.call('HINCRBY', ok, 'reserved_atoms', fmt(mest)) end
redis.call('HINCRBY', ok, 'inflight', 1)
if kck ~= '' then redis.call('INCR', kck) end
if omck ~= '' then redis.call('INCR', omck) end
if kmck ~= '' then redis.call('INCR', kmck) end
if kqk ~= '' then
  if mest > 0 then redis.call('HINCRBY', kqk, 'reserved_atoms', fmt(mest)) end
  if wexp > 0 then redis.call('EXPIREAT', kqk, wexp) end
end
if mqk ~= '' and mest > 0 then redis.call('HINCRBY', mqk, 'reserved_atoms', fmt(mest)) end
for r = 1, #rpm_keys do redis.call('INCRBY', rpm_keys[r], 1); redis.call('EXPIRE', rpm_keys[r], 125) end
for t = 1, #tpm_keys do redis.call('INCRBY', tpm_keys[t], fmt(tok)); redis.call('EXPIRE', tpm_keys[t], 125) end
local rl_ok = (req_l > 0 or tok_l > 0) and (fmt(req_l) .. '|' .. fmt(req_r) .. '|' .. fmt(req_t) .. '|' .. fmt(tok_l) .. '|' .. fmt(tok_r) .. '|' .. fmt(tok_t)) or ''
if rl_ok ~= '' then return {'OK', mwk, fmt(now), fmt(ep), fmt(ver), rl_ok} end
return {'OK', mwk, fmt(now), fmt(ep), fmt(ver)}`;

const TOP_UP_HOLD_SCRIPT = `${LUA_COMMON}
local ok, hmk = KEYS[1], KEYS[2]
local p, oid, rid, delta, mbal, ksl = ARGV[1], ARGV[2], ARGV[3], tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6])
local f = redis.call('HMGET', ok, 'avail_atoms', 'reserved_atoms', 'frozen_debt', 'next_expiry_ms')
if f[1] == false then return {'REJECT', 'ORG_UNHYDRATED'} end
local m = redis.call('HGET', hmk, rid)
if not m then return {'REJECT', 'HOLD_NOT_FOUND'} end
local a, k, w, gw, ts, mu, kc, mid, omc, kmc, tb, test, tmask = parse_meta(m)
if not a then return {'REJECT', 'HOLD_NOT_FOUND'} end
local cur = tonumber(a) or 0
if delta <= 0 then return {'OK', fmt(cur)} end
local now = now_ms()
local av, res, frz, nexp = tonumber(f[1] or '0'), tonumber(f[2] or '0'), tonumber(f[3] or '0'), tonumber(f[4] or '0')
if frz == 1 then return {'REJECT', 'FROZEN_DEBT'} end
if nexp > 0 and now >= nexp then return {'REJECT', 'STALE_EXPIRY'} end
if (av - res) < (mbal > delta and mbal or delta) then return {'REJECT', 'INSUFFICIENT_BALANCE'} end
local kqk = ''
if k ~= '' and w ~= '' then
  kqk = p .. ':quota:key:' .. k .. ':' .. w
  local kf = redis.call('HMGET', kqk, 'spent_atoms', 'reserved_atoms')
  if kf[1] == false then return {'REJECT', 'KEY_UNHYDRATED'} end
  if ksl >= 0 and tonumber(kf[1] or '0') + tonumber(kf[2] or '0') + delta > ksl then return {'REJECT', 'KEY_SPEND_LIMIT_EXCEEDED'} end
elseif ksl >= 0 then
  return {'REJECT', 'KEY_UNHYDRATED'}
end
local mqk = ''
if mu ~= '' then
  mqk = p .. ':quota:member:' .. oid .. ':' .. mu
  local mf = redis.call('HMGET', mqk, 'allocated_atoms', 'spent_atoms', 'reserved_atoms', 'expires_at_ms', 'revoked')
  if mf[1] == false then return {'REJECT', 'MEMBER_UNHYDRATED'} end
  local mal, msp, mres, mexp, mrev = tonumber(mf[1] or '0'), tonumber(mf[2] or '0'), tonumber(mf[3] or '0'), tonumber(mf[4] or '0'), tonumber(mf[5] or '0')
  if mrev == 1 or (mexp > 0 and now >= mexp) or (mal - msp - mres) < delta then return {'REJECT', 'MEMBER_ALLOCATION_EXCEEDED'} end
end
local nh = cur + delta
local tail = (mid ~= '' or tonumber(tmask or '0') > 0) and ('|' .. mid .. '|' .. omc .. '|' .. kmc .. '|' .. tb .. '|' .. test .. '|' .. tmask) or ''
redis.call('HSET', hmk, rid, fmt(nh) .. '|' .. k .. '|' .. w .. '|' .. gw .. '|' .. ts .. '|' .. mu .. '|' .. kc .. tail)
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
if m and redis.call('HDEL', hmk, ARGV[3]) == 1 then rel_meta(ARGV[1], ok, ARGV[2], m, 0); rel = 1 end
if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, ARGV[2]) end
return rel`;

const SYNC_SETTLE_SCRIPT = `${LUA_COMMON}
local ok, hmk, hek, aok = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local p, oid, rid = ARGV[1], ARGV[2], ARGV[3]
local rel, mkid, mwk, mmu = 0, '', '', ''
local atok = tonumber(ARGV[20] or '-1')
if rid ~= '' then
  local m = redis.call('HGET', hmk, rid); redis.call('ZREM', hek, rid)
  if m and redis.call('HDEL', hmk, rid) == 1 then mkid, mwk, mmu = rel_meta(p, ok, oid, m, atok); rel = 1 end
  if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid) end
end
local ou = upd_org(ok, ARGV[4], tonumber(ARGV[5]), tonumber(ARGV[6]), ARGV[7], ARGV[8])
local ku, uk, uw, kver = 0, (ARGV[9] ~= '' and ARGV[9] or mkid), (ARGV[10] ~= '' and ARGV[10] or mwk), tonumber(ARGV[12])
if uk ~= '' and uw ~= '' and kver >= 0 then ku = upd_key(p .. ':quota:key:' .. uk .. ':' .. uw, ARGV[11], kver, tonumber(ARGV[13])) end
local mu_upd, umu, mver = 0, ((ARGV[14] and ARGV[14] ~= '') and ARGV[14] or mmu), tonumber(ARGV[17] or '-1')
if umu ~= '' and mver >= 0 then mu_upd = upd_member(p .. ':quota:member:' .. oid .. ':' .. umu, ARGV[15], ARGV[16], mver, ARGV[18], ARGV[19]) end
return {rel, ou, ku, mu_upd}`;

const HYDRATE_IF_NEWER_SCRIPT = `${LUA_COMMON}
local ok = KEYS[1]
local av, ver, asof, frz, nexp = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4], ARGV[5]
local inv_ch, oid = ARGV[6] or '', ARGV[7] or ''
local prev = redis.call('HMGET', ok, 'avail_atoms', 'frozen_debt', 'next_expiry_ms')
local updated = upd_org(ok, av, ver, asof, frz, nexp)
if updated == 1 and inv_ch ~= '' and oid ~= '' then
  local new_av, new_frz, new_nexp = tonumber(av) or 0, tonumber(frz) or 0, tonumber(nexp) or 0
  local had_prev = prev[1] ~= false
  local old_av, old_nexp = tonumber(prev[1] or '0') or 0, tonumber(prev[3] or '0') or 0
  local tighter_exp = new_nexp > 0 and (old_nexp == 0 or new_nexp < old_nexp)
  if new_frz == 1 or (had_prev and (new_av < old_av or tighter_exp)) then
    redis.call('PUBLISH', inv_ch, oid)
  end
end
return updated`;

const HYDRATE_KEY_IF_NEWER_SCRIPT = `${LUA_COMMON}
return upd_key(KEYS[1], ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]))`;

const HYDRATE_MEMBER_IF_NEWER_SCRIPT = `${LUA_COMMON}
return upd_member(KEYS[1], ARGV[1], ARGV[2], tonumber(ARGV[3]), ARGV[4], ARGV[5])`;

const SYNC_MEMBER_ALLOCATION_SCRIPT = `${LUA_COMMON}
return upd_member(KEYS[1], ARGV[1], ARGV[2], tonumber(ARGV[3]), ARGV[4], ARGV[5])`;

const SWEEP_EXPIRED_SCRIPT = `${LUA_COMMON}
local ok, hmk, hek, aok = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local p, oid, grace = ARGV[1], ARGV[2], tonumber(ARGV[3] or '15000')
local cur = ARGV[4] or '0'
local lim = tonumber(ARGV[5] or '256')
if lim < 1 then lim = 256 end
local now, swept = now_ms(), 0
local ex = redis.call('ZRANGEBYSCORE', hek, '-inf', now, 'LIMIT', 0, lim)
local ex_more = #ex >= lim and 1 or 0
if #ex > 0 then
  local metas = hmget_chunks(hmk, ex)
  call_chunks('ZREM', hek, ex, 1000)
  local del_ids, del_metas = {}, {}
  for i = 1, #ex do
    if metas[i] ~= false then del_ids[#del_ids + 1] = ex[i]; del_metas[#del_metas + 1] = metas[i] end
  end
  if #del_ids > 0 then
    call_chunks('HDEL', hmk, del_ids, 1000)
    rel_many(p, ok, oid, del_metas)
    swept = swept + #del_ids
  end
end
local scan = redis.call('HSCAN', hmk, cur, 'COUNT', lim)
local next_cur, entries = scan[1], scan[2]
local alive, dead_ids, dead_metas = {}, {}, {}
for i = 1, #entries, 2 do
  local rid, m = entries[i], entries[i + 1]
  local _, _, _, gw, ts = parse_meta(m)
  local cr = tonumber(ts) or 0
  if gw and gw ~= '' and (now - cr) >= grace then
    if alive[gw] == nil then alive[gw] = redis.call('EXISTS', p .. ':gw:alive:' .. gw) == 1 end
    if not alive[gw] then dead_ids[#dead_ids + 1] = rid; dead_metas[#dead_metas + 1] = m end
  end
end
if #dead_ids > 0 then
  call_chunks('ZREM', hek, dead_ids, 1000)
  call_chunks('HDEL', hmk, dead_ids, 1000)
  rel_many(p, ok, oid, dead_metas)
  swept = swept + #dead_ids
end
if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid); redis.call('DEL', hek); next_cur = '0'; ex_more = 0 end
return {swept, next_cur, (next_cur ~= '0' or ex_more == 1) and 1 or 0}`;

export type BillingLuaScriptName =
  | "RESERVE"
  | "RESERVE_BATCH"
  | "ACQUIRE_ESCROW_LEASE"
  | "SHRINK_ESCROW_LEASE"
  | "TOP_UP_HOLD"
  | "RENEW_HOLD"
  | "RENEW_HOLD_BATCH"
  | "RELEASE_HOLD"
  | "SYNC_SETTLE"
  | "SYNC_SETTLE_BATCH"
  | "SYNC_SETTLE_ESCROW"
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
  RESERVE_BATCH: mk("RESERVE_BATCH", RESERVE_BATCH_SCRIPT),
  ACQUIRE_ESCROW_LEASE: mk("ACQUIRE_ESCROW_LEASE", ACQUIRE_ESCROW_LEASE_SCRIPT),
  SHRINK_ESCROW_LEASE: mk("SHRINK_ESCROW_LEASE", SHRINK_ESCROW_LEASE_SCRIPT),
  TOP_UP_HOLD: mk("TOP_UP_HOLD", TOP_UP_HOLD_SCRIPT),
  RENEW_HOLD: mk("RENEW_HOLD", RENEW_HOLD_SCRIPT),
  RENEW_HOLD_BATCH: mk("RENEW_HOLD_BATCH", RENEW_HOLD_BATCH_SCRIPT),
  RELEASE_HOLD: mk("RELEASE_HOLD", RELEASE_HOLD_SCRIPT),
  SYNC_SETTLE: mk("SYNC_SETTLE", SYNC_SETTLE_SCRIPT),
  SYNC_SETTLE_BATCH: mk("SYNC_SETTLE_BATCH", SYNC_SETTLE_BATCH_SCRIPT),
  SYNC_SETTLE_ESCROW: mk("SYNC_SETTLE_ESCROW", SYNC_SETTLE_ESCROW_SCRIPT),
  HYDRATE_IF_NEWER: mk("HYDRATE_IF_NEWER", HYDRATE_IF_NEWER_SCRIPT),
  HYDRATE_KEY_IF_NEWER: mk("HYDRATE_KEY_IF_NEWER", HYDRATE_KEY_IF_NEWER_SCRIPT),
  HYDRATE_MEMBER_IF_NEWER: mk("HYDRATE_MEMBER_IF_NEWER", HYDRATE_MEMBER_IF_NEWER_SCRIPT),
  SYNC_MEMBER_ALLOCATION: mk("SYNC_MEMBER_ALLOCATION", SYNC_MEMBER_ALLOCATION_SCRIPT),
  SWEEP_EXPIRED: mk("SWEEP_EXPIRED", SWEEP_EXPIRED_SCRIPT),
};
