import { LUA_COMMON, LUA_DATE_HELPERS } from "./lua-scripts-batch.ts";

export const ACQUIRE_ESCROW_LEASE_SCRIPT = `${LUA_COMMON}
${LUA_DATE_HELPERS}
local ok, hmk, hek, aok, ek, rk, kqk = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5], KEYS[6], KEYS[7]
local p, oid, lid, gw = ARGV[1], ARGV[2], ARGV[3], ARGV[4]
local target, needed, mbal, omc, ttl = tonumber(ARGV[5]), tonumber(ARGV[6]), tonumber(ARGV[7]), tonumber(ARGV[8]), tonumber(ARGV[9])
local kid, ksl, wk, wexp, wm, exp_ex = ARGV[10] or '', tonumber(ARGV[11] or '-1'), ARGV[12] or '', tonumber(ARGV[13] or '0'), ARGV[14] or '', tonumber(ARGV[15] or '0')
local now, ep = now_ms(), tonumber(redis.call('GET', ek) or '0')
local now_s, ep_s = fmt(now), fmt(ep)
if rk ~= '' and redis.call('EXISTS', rk) == 1 then return {'REJECT', 'KEY_REVOKED', now_s, ep_s, '0', '0', '0', '', '0', '0'} end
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
if f[1] == false then return {'CACHE_MISS', '', now_s, ep_s, '0', '0', '0', '', '0', '0'} end
local av, res, ver, frz, nexp, inf = tonumber(f[1] or '0'), tonumber(f[2] or '0'), tonumber(f[3] or '0'), tonumber(f[4] or '0'), tonumber(f[5] or '0'), tonumber(f[6] or '0')
local ver_s = fmt(ver)
if frz == 1 then return {'REJECT', 'FROZEN_DEBT', now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
if nexp > 0 and now >= nexp then return {'STALE_EXPIRY', '', now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
local cur_m = redis.call('HGET', hmk, lid)
if exp_ex == 1 and not cur_m then return {'LEASE_GONE', lid, now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
if exp_ex == 0 and cur_m then return {'FALLBACK_DIRECT', 'LEASE_COLLISION', now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
local gconc, conc_weight = 0, 1
local ea, ek_id, ew, egw, ets, emu, ekc, ecw = nil, '', '', '', '', '', '0', '1'
if exp_ex == 1 then
  local d1, d2, d3, d4, d5, d6
  ea, ek_id, ew, egw, ets, emu, ekc, d1, d2, d3, d4, d5, d6, ecw = parse_meta(cur_m)
  if not ea then return {'LEASE_GONE', lid, now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
  local ewgt = tonumber(ecw or '1') or 1
  if ewgt < 1 then ewgt = 1 end
  if omc > 0 then
    if omc < 128 or ewgt < 8 or inf > omc then return {'FALLBACK_DIRECT', 'LOW_CONC', now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
    gconc = ewgt
  end
  conc_weight = ewgt
elseif omc > 0 then
  gconc = math.floor((omc - inf) / 2)
  if omc < 128 or gconc < 8 then return {'FALLBACK_DIRECT', 'LOW_CONC', now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
  conc_weight = gconc
end
if needed <= 0 or target <= 0 then return {'FALLBACK_DIRECT', 'ZERO_EST', now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
local free_av = av - res - mbal
if free_av < needed * 8 then return {'FALLBACK_DIRECT', 'LOW_AVAIL', now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
local granted = math.min(target, math.floor(free_av / 2))
granted = math.floor(granted / needed) * needed
if granted < needed then return {'FALLBACK_DIRECT', 'LOW_AVAIL', now_s, ep_s, ver_s, '0', '0', '', '0', '0'} end
local mwk, win_end = '', 0
if ksl >= 0 and kid ~= '' then
  local ds = math.floor(now / 86400000); local y, mo, dy = ymd(ds)
  if wk == '' then
    if wm == 'LIFETIME' then wk = 'LIFETIME'; wexp = 0
    elseif wm == 'DAILY' then wk = string.format('%04d-%02d-%02d', y, mo, dy); wexp = (ds + 3) * 86400; win_end = (ds + 1) * 86400000
    elseif wm == 'MONTHLY' then local nmd = ymd_days(mo == 12 and (y + 1) or y, mo == 12 and 1 or (mo + 1), 1); wk = string.format('%04d-%02d', y, mo); wexp = (nmd + 2) * 86400; win_end = nmd * 86400000 end
  else
    if wm == 'DAILY' then win_end = (ds + 1) * 86400000
    elseif wm == 'MONTHLY' then win_end = ymd_days(mo == 12 and (y + 1) or y, mo == 12 and 1 or (mo + 1), 1) * 86400000 end
  end
  if kqk == '' then kqk = p .. ':quota:key:' .. kid .. ':' .. wk end
  local kf = redis.call('HMGET', kqk, 'spent_atoms', 'reserved_atoms')
  if kf[1] == false then return {'KEY_CACHE_MISS', wk, now_s, ep_s, ver_s, '0', '0', wk, '0', '0'} end
  local free_k = ksl - tonumber(kf[1] or '0') - tonumber(kf[2] or '0')
  if free_k < needed * 8 then return {'FALLBACK_DIRECT', 'LOW_KEY_SPEND', now_s, ep_s, ver_s, '0', '0', wk, '0', '0'} end
  local gk = math.floor(math.min(target, math.floor(free_k / 2)) / needed) * needed
  if gk < granted then granted = gk end
  if granted < needed then return {'FALLBACK_DIRECT', 'LOW_KEY_SPEND', now_s, ep_s, ver_s, '0', '0', wk, '0', '0'} end
  mwk = wk
end
local exp = now + ttl
if nexp > 0 and nexp < exp then exp = nexp end
if win_end > 0 and win_end < exp then exp = win_end end
if exp <= now + 500 then return {'FALLBACK_DIRECT', 'NEAR_EXPIRY', now_s, ep_s, ver_s, '0', '0', mwk, '0', '0'} end
local meta_kid = (mwk ~= '' and kid ~= '') and kid or ''
if exp_ex == 1 then
  local new_a = (tonumber(ea) or 0) + granted
  redis.call('HSET', hmk, lid, fmt(new_a) .. '|' .. ek_id .. '|' .. ew .. '|' .. egw .. '|' .. ets .. '|' .. emu .. '|' .. ekc .. '|' .. fmt(conc_weight))
  redis.call('ZADD', hek, exp, lid)
  redis.call('HINCRBY', ok, 'reserved_atoms', fmt(granted))
  if kqk ~= '' and mwk ~= '' then redis.call('HINCRBY', kqk, 'reserved_atoms', fmt(granted)); if wexp > 0 then redis.call('EXPIREAT', kqk, wexp) end end
  return {'OK', lid, now_s, ep_s, ver_s, fmt(granted), fmt(exp), mwk, fmt(gconc), '1'}
end
redis.call('HSET', hmk, lid, fmt(granted) .. '|' .. meta_kid .. '|' .. mwk .. '|' .. gw .. '|' .. now_s .. '||0|' .. fmt(conc_weight))
redis.call('ZADD', hek, exp, lid)
if inf == 0 then redis.call('SADD', aok, oid) end
redis.call('HINCRBY', ok, 'reserved_atoms', fmt(granted))
redis.call('HINCRBY', ok, 'inflight', fmt(conc_weight))
if kqk ~= '' and mwk ~= '' then redis.call('HINCRBY', kqk, 'reserved_atoms', fmt(granted)); if wexp > 0 then redis.call('EXPIREAT', kqk, wexp) end end
return {'OK', lid, now_s, ep_s, ver_s, fmt(granted), fmt(exp), mwk, fmt(gconc), '0'}`;

export const SHRINK_ESCROW_LEASE_SCRIPT = `${LUA_COMMON}
local ok, hmk, hek, aok = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local p, oid, lid, shrink = ARGV[1], ARGV[2], ARGV[3], tonumber(ARGV[4])
if shrink < 0 then
  local delta = -shrink
  local mbal, ksl = tonumber(ARGV[5] or '0'), tonumber(ARGV[6] or '-1')
  local f = redis.call('HMGET', ok, 'avail_atoms', 'reserved_atoms', 'frozen_debt', 'next_expiry_ms')
  if f[1] == false then return {'REJECT', 'ORG_UNHYDRATED'} end
  local m = redis.call('HGET', hmk, lid)
  if not m then return {'REJECT', 'HOLD_NOT_FOUND'} end
  local a, k, w, gw, ts, mu, kc, d1, d2, d3, d4, d5, d6, cw = parse_meta(m)
  if not a then return {'REJECT', 'HOLD_NOT_FOUND'} end
  local cur = tonumber(a) or 0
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
  local nh = cur + delta
  redis.call('HSET', hmk, lid, fmt(nh) .. '|' .. k .. '|' .. w .. '|' .. gw .. '|' .. ts .. '|' .. mu .. '|' .. kc .. '|' .. cw)
  redis.call('HINCRBY', ok, 'reserved_atoms', fmt(delta))
  if kqk ~= '' then redis.call('HINCRBY', kqk, 'reserved_atoms', fmt(delta)) end
  return {'OK', fmt(nh)}
end
local m = redis.call('HGET', hmk, lid)
if not m then return 0 end
local a, k, w, gw, ts, mu, kc, d1, d2, d3, d4, d5, d6, cw = parse_meta(m)
if not a then return 0 end
local cur = tonumber(a) or 0
if shrink >= cur then
  redis.call('HDEL', hmk, lid); redis.call('ZREM', hek, lid); rel_meta(p, ok, oid, m)
  if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid) end
  return 2
end
if shrink > 0 then
  decr_h(ok, 'reserved_atoms', shrink)
  if k ~= '' and w ~= '' then decr_h(p .. ':quota:key:' .. k .. ':' .. w, 'reserved_atoms', shrink) end
  redis.call('HSET', hmk, lid, fmt(cur - shrink) .. '|' .. k .. '|' .. w .. '|' .. gw .. '|' .. ts .. '|' .. mu .. '|' .. kc .. '|' .. cw)
end
return 1`;

export const SYNC_SETTLE_ESCROW_SCRIPT = `${LUA_COMMON}
local ok, hmk, hek, aok = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
local p, oid = ARGV[1], ARGV[2]
local av, ov, oa, frz, nexp = ARGV[3], tonumber(ARGV[4]), tonumber(ARGV[5]), ARGV[6], ARGV[7]
local req_n = tonumber(ARGV[8])
local rel_flags, non_idx, non_ids, non_atoks = {}, {}, {}, {}
for i = 1, req_n do
  rel_flags[i] = 0
  local rid = ARGV[8 + i]
  local atok = tonumber(ARGV[8 + req_n + i] or '-1')
  if rid ~= '' then non_idx[#non_idx + 1] = i; non_ids[#non_ids + 1] = rid; non_atoks[#non_atoks + 1] = atok end
end
if #non_ids > 0 then
  local metas = hmget_chunks(hmk, non_ids)
  call_chunks('ZREM', hek, non_ids, 1000)
  local seen, del_ids, del_metas, del_atoks = {}, {}, {}, {}
  for i = 1, #non_ids do
    local rid, m = non_ids[i], metas[i]
    if m ~= false and not seen[rid] then seen[rid] = true; del_ids[#del_ids + 1] = rid; del_metas[#del_metas + 1] = m; del_atoks[#del_atoks + 1] = non_atoks[i]; rel_flags[non_idx[i]] = 1 end
  end
  if #del_ids > 0 then
    call_chunks('HDEL', hmk, del_ids, 1000); rel_many(p, ok, oid, del_metas, del_atoks)
    if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid) end
  end
end
local oc = redis.call('HMGET', ok, 'balance_version', 'hydrated_as_of_ms')
local p_ov, p_oa = '-1', '-1'
if oc[1] == false then
  redis.call('HSET', ok, 'avail_atoms', av, 'reserved_atoms', '0', 'balance_version', fmt(ov), 'hydrated_as_of_ms', fmt(oa), 'frozen_debt', frz, 'next_expiry_ms', nexp, 'inflight', '0')
else
  p_ov, p_oa = oc[1], oc[2] or '-1'
  local cv, ca = tonumber(p_ov), tonumber(p_oa)
  if ov > cv or (ov == cv and oa > ca) then redis.call('HSET', ok, 'avail_atoms', av, 'balance_version', fmt(ov), 'hydrated_as_of_ms', fmt(oa), 'frozen_debt', frz, 'next_expiry_ms', nexp) end
end
local pos = 8 + req_n * 2 + 1
local key_n = tonumber(ARGV[pos] or '0'); pos = pos + 1
local prev_kv = {}
for i = 1, key_n do
  local kid, wk, sp, kv, kexp = ARGV[pos], ARGV[pos + 1], ARGV[pos + 2], tonumber(ARGV[pos + 3]), tonumber(ARGV[pos + 4]); pos = pos + 5
  local kk = p .. ':quota:key:' .. kid .. ':' .. wk
  local cur = redis.call('HGET', kk, 'spend_version')
  if not cur then
    prev_kv[i] = '-1'; redis.call('HSET', kk, 'spent_atoms', sp, 'reserved_atoms', '0', 'spend_version', fmt(kv))
    if kexp > 0 then redis.call('EXPIREAT', kk, kexp) end
  else
    prev_kv[i] = cur
    if kv > tonumber(cur) then redis.call('HSET', kk, 'spent_atoms', sp, 'spend_version', fmt(kv)); if kexp > 0 then redis.call('EXPIREAT', kk, kexp) end end
  end
end
local mem_n = tonumber(ARGV[pos] or '0'); pos = pos + 1
local prev_mv, prev_mr = {}, {}
for i = 1, mem_n do
  local uid, al, sp, mv, mexp, mrev = ARGV[pos], ARGV[pos + 1], ARGV[pos + 2], tonumber(ARGV[pos + 3]), ARGV[pos + 4], ARGV[pos + 5]; pos = pos + 6
  local mk = p .. ':quota:member:' .. oid .. ':' .. uid
  local cur = redis.call('HMGET', mk, 'allocation_version', 'revoked')
  if cur[1] == false then
    prev_mv[i] = '-1'; prev_mr[i] = '0'
    redis.call('HSET', mk, 'allocated_atoms', al, 'spent_atoms', sp, 'reserved_atoms', '0', 'allocation_version', fmt(mv), 'expires_at_ms', mexp, 'revoked', mrev)
  else
    prev_mv[i] = cur[1]; prev_mr[i] = cur[2] or '0'
    local cmv, cmr = tonumber(prev_mv[i]), tonumber(prev_mr[i])
    if mv > cmv or (mv == cmv and tonumber(mrev) == 1 and cmr == 0) then redis.call('HSET', mk, 'allocated_atoms', al, 'spent_atoms', sp, 'allocation_version', fmt(mv), 'expires_at_ms', mexp, 'revoked', mrev) end
  end
end
local lease_n = tonumber(ARGV[pos] or '0'); pos = pos + 1
local lease_out = {}
if lease_n > 0 then
  local now = now_ms(); local now_s = fmt(now)
  for j = 1, lease_n do
    local lid, shrink, drop_flag = ARGV[pos], tonumber(ARGV[pos + 1] or '0'), tonumber(ARGV[pos + 2] or '0')
    local top_t, mbal, ksl, rttl = tonumber(ARGV[pos + 3] or '0'), tonumber(ARGV[pos + 4] or '0'), tonumber(ARGV[pos + 5] or '-1'), tonumber(ARGV[pos + 6] or '0')
    pos = pos + 7
    local m = redis.call('HGET', hmk, lid)
    local a, k, w, gw, ts, mu, kc, cw = nil, '', '', '', '', '', '0', '1'
    if m then
      local d1, d2, d3, d4, d5, d6
      a, k, w, gw, ts, mu, kc, d1, d2, d3, d4, d5, d6, cw = parse_meta(m)
    end
    if not m or not a then
      lease_out[j] = {0, '0', '0', now_s}
    else
      local cur_a = tonumber(a) or 0
      local eff_shrink = shrink > cur_a and cur_a or (shrink < 0 and 0 or shrink)
      local new_a, granted_top = cur_a - eff_shrink, 0
      if drop_flag == 0 and top_t > 0 then
        local min_top = math.max(1, math.floor(top_t / 8))
        local of = redis.call('HMGET', ok, 'avail_atoms', 'reserved_atoms', 'frozen_debt', 'next_expiry_ms')
        local oav, ores, ofrz, onexp = tonumber(of[1] or '0'), tonumber(of[2] or '0'), tonumber(of[3] or '0'), tonumber(of[4] or '0')
        if of[1] ~= false and ofrz == 0 and (onexp == 0 or now < onexp) then
          local free_av = oav - (ores - eff_shrink) - mbal
          if free_av >= min_top * 2 then
            local cap = math.min(top_t, math.floor(free_av / 2))
            if k ~= '' and w ~= '' and ksl >= 0 then
              local kf = redis.call('HMGET', p .. ':quota:key:' .. k .. ':' .. w, 'spent_atoms', 'reserved_atoms')
              if kf[1] ~= false then
                local free_k = ksl - tonumber(kf[1] or '0') - (tonumber(kf[2] or '0') - eff_shrink)
                cap = free_k >= min_top * 2 and math.min(cap, math.floor(free_k / 2)) or 0
              else cap = 0 end
            end
            if cap >= min_top then granted_top = cap; new_a = new_a + granted_top end
          end
        end
      end
      if drop_flag == 1 or new_a <= 0 then
        redis.call('HDEL', hmk, lid); redis.call('ZREM', hek, lid); rel_meta(p, ok, oid, m)
        if redis.call('HLEN', hmk) == 0 then redis.call('SREM', aok, oid) end
        lease_out[j] = {2, '0', '0', now_s}
      else
        local net = new_a - cur_a
        if net > 0 then
          redis.call('HINCRBY', ok, 'reserved_atoms', fmt(net))
          if k ~= '' and w ~= '' then redis.call('HINCRBY', p .. ':quota:key:' .. k .. ':' .. w, 'reserved_atoms', fmt(net)) end
        elseif net < 0 then
          decr_h(ok, 'reserved_atoms', -net)
          if k ~= '' and w ~= '' then decr_h(p .. ':quota:key:' .. k .. ':' .. w, 'reserved_atoms', -net) end
        end
        if net ~= 0 then redis.call('HSET', hmk, lid, fmt(new_a) .. '|' .. k .. '|' .. w .. '|' .. gw .. '|' .. ts .. '|' .. mu .. '|' .. kc .. '|' .. cw) end
        local new_exp = 0
        if rttl > 0 then
          local onexp = tonumber(redis.call('HGET', ok, 'next_expiry_ms') or '0')
          local cand = now + rttl
          if onexp > 0 and onexp < cand then cand = onexp end
          if cand > now + 500 then redis.call('ZADD', hek, cand, lid); new_exp = cand end
        end
        lease_out[j] = {1, fmt(granted_top), fmt(new_exp), now_s}
      end
    end
  end
end
return {p_ov, p_oa, rel_flags, prev_kv, prev_mv, prev_mr, lease_out}`;
