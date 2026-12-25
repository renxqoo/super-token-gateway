import { LUA_RL_HELPERS } from "./rate-limit-math.ts";

export const LUA_COMMON = `local function fmt(n) return n == 0 and '0' or string.format('%.0f', n) end
local function now_ms() local t = redis.call('TIME'); return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000) end
${LUA_RL_HELPERS}
local function decr_h(k, f, d)
  if d <= 0 then return end
  local v = redis.call('HINCRBY', k, f, fmt(-d))
  if v < 0 then
    if redis.call('HLEN', k) == 1 then redis.call('DEL', k) else redis.call('HSET', k, f, '0') end
  end
end
local function decr_k(k, d)
  if d <= 0 then return end
  local c = redis.call('DECRBY', k, d)
  if c <= 0 then redis.call('DEL', k) end
end
local function call_chunks(cmd, key, list, step)
  local n = #list
  if n == 0 then return end
  if n <= step then redis.call(cmd, key, unpack(list)); return end
  for i = 1, n, step do
    local e = i + step - 1
    if e > n then e = n end
    redis.call(cmd, key, unpack(list, i, e))
  end
end
local function hmget_chunks(key, ids)
  local n = #ids
  if n == 0 then return {} end
  if n <= 1000 then return redis.call('HMGET', key, unpack(ids)) end
  local out = {}
  for i = 1, n, 1000 do
    local e = i + 999
    if e > n then e = n end
    local part = redis.call('HMGET', key, unpack(ids, i, e))
    for j = 1, #part do out[i + j - 1] = part[j] end
  end
  return out
end
local function parse_meta(m)
  local a, k, w, gw, ts, mu, kc, mid, omc, kmc, tb, test, tmask = string.match(m, '^([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)$')
  if a then return a, k, w, gw, ts, mu, kc, mid, omc, kmc, tb, test, tmask, '1' end
  local cw
  a, k, w, gw, ts, mu, kc, cw = string.match(m, '^([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)$')
  if a then return a, k, w, gw, ts, mu, kc, '', '0', '0', '', '0', '0', (cw ~= '' and cw or '1') end
  a, k, w, gw, ts, mu, kc = string.match(m, '^([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)$')
  if a then return a, k, w, gw, ts, mu, kc, '', '0', '0', '', '0', '0', '1' end
  a, k, w, gw, ts, mu = string.match(m, '^([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)$')
  if a then return a, k, w, gw, ts, mu, '1', '', '0', '0', '', '0', '0', '1' end
  a, k, w, gw, ts = string.match(m, '^([^|]*)|([^|]*)|([^|]*)|([^|]*)|([^|]*)$')
  if a then return a, k, w, gw, ts, '', '1', '', '0', '0', '', '0', '0', '1' end
  return nil
end
local function rel_meta(p, ok, oid, m, actual_tok)
  local a, k, w, _, _, mu, kc, mid, omc, kmc, tb, test, tmask, cw = parse_meta(m); if not a then return '', '', '' end
  local n = tonumber(a) or 0
  local wgt = tonumber(cw or '1') or 1
  if wgt < 1 then wgt = 1 end
  decr_h(ok, 'reserved_atoms', n); decr_h(ok, 'inflight', wgt)
  if k ~= '' then
    if kc ~= '0' then decr_k(p .. ':conc:key:' .. k, 1) end
    if w ~= '' then decr_h(p .. ':quota:key:' .. k .. ':' .. w, 'reserved_atoms', n) end
  end
  if mid ~= '' and omc == '1' then decr_k(p .. ':conc:om:' .. oid .. ':' .. mid, 1) end
  if k ~= '' and mid ~= '' and kmc == '1' then decr_k(p .. ':conc:km:' .. k .. ':' .. mid, 1) end
  if mu ~= '' then decr_h(p .. ':quota:member:' .. oid .. ':' .. mu, 'reserved_atoms', n) end
  local mask = tonumber(tmask or '0') or 0
  if mask > 0 and tb ~= '' and actual_tok ~= nil and actual_tok >= 0 then
    local est = tonumber(test or '0') or 0
    rl_adj_mask(p, oid, k, mid, tb, actual_tok - est, mask)
  end
  return k, w, mu
end
local function rel_many(p, ok, oid, metas, actual_toks)
  local tot_a, tot_c, kc_map, omc_map, kmc_map, kw_map, mu_map, tpm_map = 0, 0, {}, {}, {}, {}, {}, {}
  for i = 1, #metas do
    local a, k, w, _, _, mu, kc, mid, omc, kmc, tb, test, tmask, cw = parse_meta(metas[i])
    if a then
      local n = tonumber(a) or 0
      local wgt = tonumber(cw or '1') or 1
      if wgt < 1 then wgt = 1 end
      tot_a = tot_a + n; tot_c = tot_c + wgt
      if k ~= '' then
        if kc ~= '0' then kc_map[k] = (kc_map[k] or 0) + 1 end
        if w ~= '' then local kw = k .. ':' .. w; kw_map[kw] = (kw_map[kw] or 0) + n end
      end
      if mid ~= '' and omc == '1' then omc_map[mid] = (omc_map[mid] or 0) + 1 end
      if k ~= '' and mid ~= '' and kmc == '1' then local km = k .. ':' .. mid; kmc_map[km] = (kmc_map[km] or 0) + 1 end
      if mu ~= '' then mu_map[mu] = (mu_map[mu] or 0) + n end
      local mask = tonumber(tmask or '0') or 0
      local atok = actual_toks and actual_toks[i] or 0
      if mask > 0 and tb ~= '' and atok >= 0 then
        local d = atok - (tonumber(test or '0') or 0)
        if d ~= 0 then
          if mask % 2 == 1 then local tk = p .. ':rl:tpm:org:' .. oid .. ':' .. tb; tpm_map[tk] = (tpm_map[tk] or 0) + d end
          if math.floor(mask / 2) % 2 == 1 and k ~= '' then local tk = p .. ':rl:tpm:' .. k .. ':' .. tb; tpm_map[tk] = (tpm_map[tk] or 0) + d end
          if math.floor(mask / 4) % 2 == 1 and mid ~= '' then local tk = p .. ':rl:tpm:om:' .. oid .. ':' .. mid .. ':' .. tb; tpm_map[tk] = (tpm_map[tk] or 0) + d end
          if math.floor(mask / 8) % 2 == 1 and k ~= '' and mid ~= '' then local tk = p .. ':rl:tpm:km:' .. k .. ':' .. mid .. ':' .. tb; tpm_map[tk] = (tpm_map[tk] or 0) + d end
        end
      end
    end
  end
  if tot_c == 0 then return end
  decr_h(ok, 'reserved_atoms', tot_a); decr_h(ok, 'inflight', tot_c)
  for k, d in pairs(kc_map) do decr_k(p .. ':conc:key:' .. k, d) end
  for mid, d in pairs(omc_map) do decr_k(p .. ':conc:om:' .. oid .. ':' .. mid, d) end
  for km, d in pairs(kmc_map) do decr_k(p .. ':conc:km:' .. km, d) end
  for kw, d in pairs(kw_map) do decr_h(p .. ':quota:key:' .. kw, 'reserved_atoms', d) end
  for mu, d in pairs(mu_map) do decr_h(p .. ':quota:member:' .. oid .. ':' .. mu, 'reserved_atoms', d) end
  for tk, d in pairs(tpm_map) do rl_adj_key(tk, d) end
end
local function upd_org(ok, av, ver, asof, frz, nexp)
  local c = redis.call('HMGET', ok, 'balance_version', 'hydrated_as_of_ms')
  if c[1] == false then
    redis.call('HSET', ok, 'avail_atoms', av, 'reserved_atoms', '0', 'balance_version', fmt(ver), 'hydrated_as_of_ms', fmt(asof), 'frozen_debt', frz, 'next_expiry_ms', nexp, 'inflight', '0')
    return 1
  end
  local cv, ca = tonumber(c[1] or '-1'), tonumber(c[2] or '-1')
  if ver > cv or (ver == cv and asof > ca) then
    redis.call('HSET', ok, 'avail_atoms', av, 'balance_version', fmt(ver), 'hydrated_as_of_ms', fmt(asof), 'frozen_debt', frz, 'next_expiry_ms', nexp)
    return 1
  end
  return 0
end
local function upd_key(kk, sp, ver, exp)
  local cur = redis.call('HGET', kk, 'spend_version')
  if not cur then
    redis.call('HSET', kk, 'spent_atoms', sp, 'reserved_atoms', '0', 'spend_version', fmt(ver))
    if exp > 0 then redis.call('EXPIREAT', kk, exp) end
    return 1
  end
  if ver > tonumber(cur) then
    redis.call('HSET', kk, 'spent_atoms', sp, 'spend_version', fmt(ver))
    if exp > 0 then redis.call('EXPIREAT', kk, exp) end
    return 1
  end
  return 0
end
local function upd_member(mk, al, sp, ver, exp, rev)
  local cur = redis.call('HMGET', mk, 'allocation_version', 'revoked')
  if cur[1] == false then
    redis.call('HSET', mk, 'allocated_atoms', al, 'spent_atoms', sp, 'reserved_atoms', '0', 'allocation_version', fmt(ver), 'expires_at_ms', exp, 'revoked', rev)
    return 1
  end
  local cv, crev = tonumber(cur[1] or '-1'), tonumber(cur[2] or '0')
  if ver > cv or (ver == cv and tonumber(rev) == 1 and crev == 0) then
    redis.call('HSET', mk, 'allocated_atoms', al, 'spent_atoms', sp, 'allocation_version', fmt(ver), 'expires_at_ms', exp, 'revoked', rev)
    return 1
  end
  return 0
end`;

export const LUA_DATE_HELPERS = `local function ymd(ds)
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
end`;

export const RESERVE_BATCH_SCRIPT = `${LUA_COMMON}
${LUA_DATE_HELPERS}
local ok, hmk, hek, aok, ek = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5]
local p, oid, count = ARGV[1], ARGV[2], tonumber(ARGV[3])
local STRIDE = 26
local now, ep = now_ms(), tonumber(redis.call('GET', ek) or '0')
local now_s, ep_s = fmt(now), fmt(ep)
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
local out = {}
if f[1] == false then
  local rev_c = {}
  for i = 1, count do
    local rk = ARGV[3 + (i - 1) * STRIDE + 17]
    if rk ~= '' then
      if rev_c[rk] == nil then rev_c[rk] = redis.call('EXISTS', rk) == 1 end
      if rev_c[rk] then out[i] = {'REJECT', 'KEY_REVOKED', now_s, ep_s, '0'} else out[i] = {'CACHE_MISS', '', now_s, ep_s, '0'} end
    else
      out[i] = {'CACHE_MISS', '', now_s, ep_s, '0'}
    end
  end
  return out
end
local av, res, ver, frz, nexp, inf = tonumber(f[1] or '0'), tonumber(f[2] or '0'), tonumber(f[3] or '0'), tonumber(f[4] or '0'), tonumber(f[5] or '0'), tonumber(f[6] or '0')
local ver_s = fmt(ver)
if frz == 1 or (nexp > 0 and now >= nexp) then
  local rev_c = {}
  for i = 1, count do
    local rk = ARGV[3 + (i - 1) * STRIDE + 17]
    local is_rev = false
    if rk ~= '' then
      if rev_c[rk] == nil then rev_c[rk] = redis.call('EXISTS', rk) == 1 end
      is_rev = rev_c[rk]
    end
    if is_rev then out[i] = {'REJECT', 'KEY_REVOKED', now_s, ep_s, '0'}
    elseif frz == 1 then out[i] = {'REJECT', 'FROZEN_DEBT', now_s, ep_s, ver_s}
    else out[i] = {'STALE_EXPIRY', '', now_s, ep_s, ver_s} end
  end
  return out
end
local rids = {}
for i = 1, count do rids[i] = ARGV[3 + (i - 1) * STRIDE + 1] end
local existing_holds = hmget_chunks(hmk, rids)
local b, elapsed = math.floor(now / 60000), now % 60000
local bs, pbs = fmt(b), fmt(b - 1)
local ds = math.floor(now / 86400000)
local cy, cmo, cdy = ymd(ds)
local daily_wk, daily_exp = string.format('%04d-%02d-%02d', cy, cmo, cdy), (ds + 3) * 86400
local monthly_wk, monthly_exp = string.format('%04d-%02d', cy, cmo), (ymd_days(cmo == 12 and (cy + 1) or cy, cmo == 12 and 1 or (cmo + 1), 1) + 2) * 86400
local rev_c, batch_rids = {}, {}
local conc_cur, conc_del = {}, {}
local rl_prev, rl_cur, rl_del = {}, {}, {}
local kq_spent, kq_res, kq_miss, kq_del, kq_exp = {}, {}, {}, {}, {}
local mq_al, mq_sp, mq_res, mq_exp, mq_rev, mq_miss, mq_del = {}, {}, {}, {}, {}, {}, {}
local d_res, d_inf = 0, 0
local hset_args, zadd_args = {}, {}
local function get_conc(k)
  if conc_cur[k] == nil then conc_cur[k] = tonumber(redis.call('GET', k) or '0') end
  return conc_cur[k] + (conc_del[k] or 0)
end
local function eval_rl(kp, delta, lim)
  if rl_cur[kp] == nil then
    rl_prev[kp] = tonumber(redis.call('GET', kp .. ':' .. pbs) or '0')
    rl_cur[kp] = tonumber(redis.call('GET', kp .. ':' .. bs) or '0')
  end
  return rl_eval(rl_prev[kp], rl_cur[kp] + (rl_del[kp] or 0), delta, lim, elapsed)
end
for i = 1, count do
  local base = 3 + (i - 1) * STRIDE
  local rid, kid, gw = ARGV[base + 1], ARGV[base + 2], ARGV[base + 3]
  local mest, mbal, ttl = tonumber(ARGV[base + 4]), tonumber(ARGV[base + 5]), tonumber(ARGV[base + 6])
  local omc, kmc, rpm = tonumber(ARGV[base + 7]), tonumber(ARGV[base + 8]), tonumber(ARGV[base + 9])
  local tpm, tok, ksl = tonumber(ARGV[base + 10]), tonumber(ARGV[base + 11]), tonumber(ARGV[base + 12])
  local wk, wexp, wm, mu, rk = ARGV[base + 13], tonumber(ARGV[base + 14]), ARGV[base + 15], ARGV[base + 16], ARGV[base + 17]
  local mid = ARGV[base + 18] or ''
  local orpm, otpm = tonumber(ARGV[base + 19] or '0'), tonumber(ARGV[base + 20] or '0')
  local ommc, omrpm, omtpm = tonumber(ARGV[base + 21] or '0'), tonumber(ARGV[base + 22] or '0'), tonumber(ARGV[base + 23] or '0')
  local kmmc, kmrpm, kmtpm = tonumber(ARGV[base + 24] or '0'), tonumber(ARGV[base + 25] or '0'), tonumber(ARGV[base + 26] or '0')
  local done = false
  if rk ~= '' then
    if rev_c[rk] == nil then rev_c[rk] = redis.call('EXISTS', rk) == 1 end
    if rev_c[rk] then out[i] = {'REJECT', 'KEY_REVOKED', now_s, ep_s, '0'}; done = true end
  end
  if not done and (existing_holds[i] ~= false or batch_rids[rid]) then
    out[i] = {'REJECT', 'DUPLICATE_REQUEST', now_s, ep_s, ver_s}; done = true
  end
  local kck = (kid ~= '' and kmc > 0) and (p .. ':conc:key:' .. kid) or ''
  local omck = (mid ~= '' and ommc > 0) and (p .. ':conc:om:' .. oid .. ':' .. mid) or ''
  local kmck = (kid ~= '' and mid ~= '' and kmmc > 0) and (p .. ':conc:km:' .. kid .. ':' .. mid) or ''
  if not done and omc > 0 and (inf + d_inf + 1) > omc then
    out[i] = {'REJECT', 'ORG_CONCURRENCY_LIMIT', now_s, ep_s, ver_s, 'org|concurrency|' .. fmt(omc) .. '|1000|0|0|0|0|0|0|0'}; done = true
  end
  if not done and kck ~= '' and get_conc(kck) + 1 > kmc then
    out[i] = {'REJECT', 'KEY_CONCURRENCY_LIMIT', now_s, ep_s, ver_s, 'api_key|concurrency|' .. fmt(kmc) .. '|1000|0|0|0|0|0|0|0'}; done = true
  end
  if not done and omck ~= '' and get_conc(omck) + 1 > ommc then
    out[i] = {'REJECT', 'ORG_MODEL_CONCURRENCY_LIMIT', now_s, ep_s, ver_s, 'org_model|concurrency|' .. fmt(ommc) .. '|1000|0|0|0|0|0|0|0'}; done = true
  end
  if not done and kmck ~= '' and get_conc(kmck) + 1 > kmmc then
    out[i] = {'REJECT', 'KEY_MODEL_CONCURRENCY_LIMIT', now_s, ep_s, ver_s, 'key_model|concurrency|' .. fmt(kmmc) .. '|1000|0|0|0|0|0|0|0'}; done = true
  end
  local req_l, req_r, req_t = 0, 0, 0
  local tok_l, tok_r, tok_t = 0, 0, 0
  local rpm_keys, tpm_keys = {}, {}
  local tmask = 0
  if not done then
    local rej_s, rej_l, rej_rt = '', 0, 0
    local checks = {
      {orpm, p .. ':rl:rpm:org:' .. oid, 'org'},
      {kid ~= '' and rpm or 0, p .. ':rl:rpm:' .. kid, 'api_key'},
      {mid ~= '' and omrpm or 0, p .. ':rl:rpm:om:' .. oid .. ':' .. mid, 'org_model'},
      {(kid ~= '' and mid ~= '') and kmrpm or 0, p .. ':rl:rpm:km:' .. kid .. ':' .. mid, 'key_model'},
    }
    for c = 1, 4 do
      local lim, kp, sc = checks[c][1], checks[c][2], checks[c][3]
      if lim > 0 then
        local pass, rem, rst = eval_rl(kp, 1, lim)
        if not pass then
          if rej_s == '' or rst > rej_rt then rej_s, rej_l, rej_rt = sc, lim, rst end
        else
          rpm_keys[#rpm_keys + 1] = kp
          req_l, req_r, req_t = pick_tight(req_l, req_r, req_t, lim, rem, rst)
        end
      end
    end
    if rej_s ~= '' then
      out[i] = {'REJECT', 'RATE_LIMIT_RPM', now_s, ep_s, ver_s, rej_s .. '|rpm|' .. fmt(rej_l) .. '|' .. fmt(rej_rt) .. '|0|' .. fmt(rej_l) .. '|0|' .. fmt(rej_rt) .. '|0|0|0'}
      done = true
    end
  end
  if not done and tok > 0 then
    local rej_s, rej_l, rej_rt, rej_sg = '', 0, 0, false
    local tchecks = {
      {otpm, p .. ':rl:tpm:org:' .. oid, 'org', 1},
      {kid ~= '' and tpm or 0, p .. ':rl:tpm:' .. kid, 'api_key', 2},
      {mid ~= '' and omtpm or 0, p .. ':rl:tpm:om:' .. oid .. ':' .. mid, 'org_model', 4},
      {(kid ~= '' and mid ~= '') and kmtpm or 0, p .. ':rl:tpm:km:' .. kid .. ':' .. mid, 'key_model', 8},
    }
    for c = 1, 4 do
      local lim, kp, sc, bit = tchecks[c][1], tchecks[c][2], tchecks[c][3], tchecks[c][4]
      if lim > 0 then
        local pass, rem, rst, sg = eval_rl(kp, tok, lim)
        if not pass then
          if rej_s == '' or rst > rej_rt then rej_s, rej_l, rej_rt, rej_sg = sc, lim, rst, sg end
        else
          tpm_keys[#tpm_keys + 1] = kp
          tmask = tmask + bit
          tok_l, tok_r, tok_t = pick_tight(tok_l, tok_r, tok_t, lim, rem, rst)
        end
      end
    end
    if rej_s ~= '' then
      out[i] = {'REJECT', 'RATE_LIMIT_TPM', now_s, ep_s, ver_s, rej_s .. '|tpm|' .. fmt(rej_l) .. '|' .. fmt(rej_rt) .. '|' .. (rej_sg and '1' or '0') .. '|' .. fmt(req_l) .. '|' .. fmt(req_r) .. '|' .. fmt(req_t) .. '|' .. fmt(rej_l) .. '|0|' .. fmt(rej_rt)}
      done = true
    end
  end
  if not done and (av - (res + d_res)) < (mbal > mest and mbal or mest) then
    out[i] = {'REJECT', 'INSUFFICIENT_BALANCE', now_s, ep_s, ver_s}; done = true
  end
  local kqk, mwk = '', ''
  if not done and ksl >= 0 and kid ~= '' then
    if wk == '' then
      if wm == 'LIFETIME' then wk = 'LIFETIME'; wexp = 0
      elseif wm == 'DAILY' then wk = daily_wk; wexp = daily_exp
      elseif wm == 'MONTHLY' then wk = monthly_wk; wexp = monthly_exp end
    end
    kqk = p .. ':quota:key:' .. kid .. ':' .. wk
    if kq_miss[kqk] == nil then
      local kf = redis.call('HMGET', kqk, 'spent_atoms', 'reserved_atoms')
      if kf[1] == false then kq_miss[kqk] = true else kq_miss[kqk] = false; kq_spent[kqk] = tonumber(kf[1] or '0'); kq_res[kqk] = tonumber(kf[2] or '0') end
    end
    if kq_miss[kqk] then
      out[i] = {'KEY_CACHE_MISS', wk, now_s, ep_s, ver_s}; done = true
    elseif kq_spent[kqk] + kq_res[kqk] + (kq_del[kqk] or 0) + mest > ksl then
      out[i] = {'REJECT', 'KEY_SPEND_LIMIT_EXCEEDED', now_s, ep_s, ver_s}; done = true
    else
      mwk = wk
    end
  end
  local mqk = ''
  if not done and mu ~= '' then
    mqk = p .. ':quota:member:' .. oid .. ':' .. mu
    if mq_miss[mqk] == nil then
      local mf = redis.call('HMGET', mqk, 'allocated_atoms', 'spent_atoms', 'reserved_atoms', 'expires_at_ms', 'revoked')
      if mf[1] == false then mq_miss[mqk] = true
      else mq_miss[mqk] = false; mq_al[mqk] = tonumber(mf[1] or '0'); mq_sp[mqk] = tonumber(mf[2] or '0'); mq_res[mqk] = tonumber(mf[3] or '0'); mq_exp[mqk] = tonumber(mf[4] or '0'); mq_rev[mqk] = tonumber(mf[5] or '0') end
    end
    if mq_miss[mqk] then
      out[i] = {'MEMBER_CACHE_MISS', mu, now_s, ep_s, ver_s}; done = true
    elseif mq_rev[mqk] == 1 or (mq_exp[mqk] > 0 and now >= mq_exp[mqk]) or (mq_al[mqk] - mq_sp[mqk] - (mq_res[mqk] + (mq_del[mqk] or 0))) < mest then
      out[i] = {'REJECT', 'MEMBER_ALLOCATION_EXCEEDED', now_s, ep_s, ver_s}; done = true
    end
  end
  if not done then
    batch_rids[rid] = true
    d_res = d_res + mest; d_inf = d_inf + 1
    local kc_flag = kck ~= '' and '1' or '0'
    local omc_flag = omck ~= '' and '1' or '0'
    local kmc_flag = kmck ~= '' and '1' or '0'
    local store_mid = (omc_flag == '1' or kmc_flag == '1' or tmask >= 4) and mid or ''
    local meta_tail = (store_mid ~= '' or tmask > 0) and ('|' .. store_mid .. '|' .. omc_flag .. '|' .. kmc_flag .. '|' .. (tmask > 0 and bs or '') .. '|' .. (tmask > 0 and fmt(tok) or '0') .. '|' .. fmt(tmask)) or ''
    hset_args[#hset_args + 1] = rid
    hset_args[#hset_args + 1] = fmt(mest) .. '|' .. kid .. '|' .. mwk .. '|' .. gw .. '|' .. now_s .. '|' .. mu .. '|' .. kc_flag .. meta_tail
    zadd_args[#zadd_args + 1] = now + ttl
    zadd_args[#zadd_args + 1] = rid
    if kck ~= '' then conc_del[kck] = (conc_del[kck] or 0) + 1 end
    if omck ~= '' then conc_del[omck] = (conc_del[omck] or 0) + 1 end
    if kmck ~= '' then conc_del[kmck] = (conc_del[kmck] or 0) + 1 end
    if kqk ~= '' then kq_del[kqk] = (kq_del[kqk] or 0) + mest; if wexp > 0 then kq_exp[kqk] = wexp end end
    if mqk ~= '' then mq_del[mqk] = (mq_del[mqk] or 0) + mest end
    for r = 1, #rpm_keys do local kp = rpm_keys[r]; rl_del[kp] = (rl_del[kp] or 0) + 1 end
    for t = 1, #tpm_keys do local kp = tpm_keys[t]; rl_del[kp] = (rl_del[kp] or 0) + tok end
    local rl_ok = (req_l > 0 or tok_l > 0) and (fmt(req_l) .. '|' .. fmt(req_r) .. '|' .. fmt(req_t) .. '|' .. fmt(tok_l) .. '|' .. fmt(tok_r) .. '|' .. fmt(tok_t)) or ''
    if rl_ok ~= '' then out[i] = {'OK', mwk, now_s, ep_s, ver_s, rl_ok} else out[i] = {'OK', mwk, now_s, ep_s, ver_s} end
  end
end
if d_inf > 0 then
  call_chunks('HSET', hmk, hset_args, 1000)
  call_chunks('ZADD', hek, zadd_args, 1000)
  if inf == 0 then redis.call('SADD', aok, oid) end
  if d_res > 0 then redis.call('HINCRBY', ok, 'reserved_atoms', fmt(d_res)) end
  redis.call('HINCRBY', ok, 'inflight', d_inf)
  for ck, d in pairs(conc_del) do redis.call('INCRBY', ck, d) end
  for kqk, d in pairs(kq_del) do
    if d > 0 then redis.call('HINCRBY', kqk, 'reserved_atoms', fmt(d)) end
    if kq_exp[kqk] and kq_exp[kqk] > 0 then redis.call('EXPIREAT', kqk, kq_exp[kqk]) end
  end
  for mqk, d in pairs(mq_del) do if d > 0 then redis.call('HINCRBY', mqk, 'reserved_atoms', fmt(d)) end end
  for kp, d in pairs(rl_del) do local rk = kp .. ':' .. bs; redis.call('INCRBY', rk, fmt(d)); redis.call('EXPIRE', rk, 125) end
end
return out`;

export const RENEW_HOLD_BATCH_SCRIPT = `${LUA_COMMON}
local hmk, hek = KEYS[1], KEYS[2]
local n = math.floor(#ARGV / 2)
if n == 0 then return {} end
local now = now_ms()
local ids = {}
for i = 1, n do ids[i] = ARGV[2 * i - 1] end
local ex = hmget_chunks(hmk, ids)
local zargs, out = {}, {}
for i = 1, n do
  if ex[i] ~= false then
    zargs[#zargs + 1] = now + tonumber(ARGV[2 * i])
    zargs[#zargs + 1] = ids[i]
    out[i] = 1
  else
    out[i] = 0
  end
end
if #zargs > 0 then call_chunks('ZADD', hek, zargs, 1000) end
return out`;

export const SYNC_SETTLE_BATCH_SCRIPT = `${LUA_COMMON}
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
    if m ~= false and not seen[rid] then
      seen[rid] = true
      del_ids[#del_ids + 1] = rid
      del_metas[#del_metas + 1] = m
      del_atoks[#del_atoks + 1] = non_atoks[i]
      rel_flags[non_idx[i]] = 1
    end
  end
  if #del_ids > 0 then
    call_chunks('HDEL', hmk, del_ids, 1000)
    rel_many(p, ok, oid, del_metas, del_atoks)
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
  if ov > cv or (ov == cv and oa > ca) then
    redis.call('HSET', ok, 'avail_atoms', av, 'balance_version', fmt(ov), 'hydrated_as_of_ms', fmt(oa), 'frozen_debt', frz, 'next_expiry_ms', nexp)
  end
end
local pos = 8 + req_n * 2 + 1
local key_n = tonumber(ARGV[pos] or '0')
pos = pos + 1
local prev_kv = {}
for i = 1, key_n do
  local kid, wk, sp, kv, kexp = ARGV[pos], ARGV[pos + 1], ARGV[pos + 2], tonumber(ARGV[pos + 3]), tonumber(ARGV[pos + 4])
  pos = pos + 5
  local kk = p .. ':quota:key:' .. kid .. ':' .. wk
  local cur = redis.call('HGET', kk, 'spend_version')
  if not cur then
    prev_kv[i] = '-1'
    redis.call('HSET', kk, 'spent_atoms', sp, 'reserved_atoms', '0', 'spend_version', fmt(kv))
    if kexp > 0 then redis.call('EXPIREAT', kk, kexp) end
  else
    prev_kv[i] = cur
    if kv > tonumber(cur) then
      redis.call('HSET', kk, 'spent_atoms', sp, 'spend_version', fmt(kv))
      if kexp > 0 then redis.call('EXPIREAT', kk, kexp) end
    end
  end
end
local mem_n = tonumber(ARGV[pos] or '0')
pos = pos + 1
local prev_mv, prev_mr = {}, {}
for i = 1, mem_n do
  local uid, al, sp, mv, mexp, mrev = ARGV[pos], ARGV[pos + 1], ARGV[pos + 2], tonumber(ARGV[pos + 3]), ARGV[pos + 4], ARGV[pos + 5]
  pos = pos + 6
  local mk = p .. ':quota:member:' .. oid .. ':' .. uid
  local cur = redis.call('HMGET', mk, 'allocation_version', 'revoked')
  if cur[1] == false then
    prev_mv[i] = '-1'; prev_mr[i] = '0'
    redis.call('HSET', mk, 'allocated_atoms', al, 'spent_atoms', sp, 'reserved_atoms', '0', 'allocation_version', fmt(mv), 'expires_at_ms', mexp, 'revoked', mrev)
  else
    prev_mv[i] = cur[1]; prev_mr[i] = cur[2] or '0'
    local cmv, cmr = tonumber(prev_mv[i]), tonumber(prev_mr[i])
    if mv > cmv or (mv == cmv and tonumber(mrev) == 1 and cmr == 0) then
      redis.call('HSET', mk, 'allocated_atoms', al, 'spent_atoms', sp, 'allocation_version', fmt(mv), 'expires_at_ms', mexp, 'revoked', mrev)
    end
  end
end
return {p_ov, p_oa, rel_flags, prev_kv, prev_mv, prev_mr}`;
