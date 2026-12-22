import { type JsonObject } from '@/api/shared'

export type RoutePolicyFormState = {
  conversionMode: 'default' | 'compat' | 'strict'
  blockedParameters: string
  allowedParameters: string
  maxAttempts: string
  connectTimeoutMs: string
  firstContentTimeoutMs: string
  streamIdleTimeoutMs: string
  retryOnAmbiguous: boolean
}

export function initRoutePolicyState(
  requestPolicy?: JsonObject,
  retryPolicy?: JsonObject
): RoutePolicyFormState {
  const mode = requestPolicy?.conversion_mode
  const blocked = Array.isArray(requestPolicy?.blocked_parameters)
    ? requestPolicy.blocked_parameters
        .filter((v): v is string => typeof v === 'string')
        .join(', ')
    : ''
  const allowed = Array.isArray(requestPolicy?.allowed_parameters)
    ? requestPolicy.allowed_parameters
        .filter((v): v is string => typeof v === 'string')
        .join(', ')
    : ''
  return {
    conversionMode: mode === 'strict' || mode === 'compat' ? mode : 'default',
    blockedParameters: blocked,
    allowedParameters: allowed,
    maxAttempts:
      typeof retryPolicy?.max_attempts === 'number'
        ? String(retryPolicy.max_attempts)
        : '',
    connectTimeoutMs:
      typeof retryPolicy?.connect_timeout_ms === 'number'
        ? String(retryPolicy.connect_timeout_ms)
        : '',
    firstContentTimeoutMs:
      typeof retryPolicy?.first_content_timeout_ms === 'number'
        ? String(retryPolicy.first_content_timeout_ms)
        : '',
    streamIdleTimeoutMs:
      typeof retryPolicy?.stream_idle_timeout_ms === 'number'
        ? String(retryPolicy.stream_idle_timeout_ms)
        : '',
    retryOnAmbiguous: retryPolicy?.retry_on_ambiguous === true,
  }
}

function parseOptionalInt(
  raw: string,
  label: string,
  min: number,
  max: number
): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const num = Number(trimmed)
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`${label}须为 ${min}–${max} 之间的整数`)
  }
  return num
}

export function buildRoutePolicyPayloads(
  state: RoutePolicyFormState,
  prevRequestPolicy?: JsonObject,
  prevRetryPolicy?: JsonObject
): { requestPolicy: JsonObject; retryPolicy: JsonObject } {
  const requestPolicy: JsonObject = { ...(prevRequestPolicy ?? {}) }
  if (state.conversionMode === 'default') {
    delete requestPolicy.conversion_mode
  } else {
    requestPolicy.conversion_mode = state.conversionMode
  }
  const blocked = state.blockedParameters
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (blocked.length > 0) {
    requestPolicy.blocked_parameters = blocked
  } else {
    delete requestPolicy.blocked_parameters
  }
  const allowed = state.allowedParameters
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  if (allowed.length > 0) {
    requestPolicy.allowed_parameters = allowed
  } else {
    delete requestPolicy.allowed_parameters
  }

  const retryPolicy: JsonObject = { ...(prevRetryPolicy ?? {}) }
  const maxAttempts = parseOptionalInt(state.maxAttempts, '最大重试次数', 1, 10)
  if (maxAttempts !== undefined) retryPolicy.max_attempts = maxAttempts
  else delete retryPolicy.max_attempts

  const connectMs = parseOptionalInt(
    state.connectTimeoutMs,
    '连接超时(ms)',
    100,
    60_000
  )
  if (connectMs !== undefined) retryPolicy.connect_timeout_ms = connectMs
  else delete retryPolicy.connect_timeout_ms

  const firstMs = parseOptionalInt(
    state.firstContentTimeoutMs,
    '首字超时(ms)',
    100,
    1_800_000
  )
  if (firstMs !== undefined) retryPolicy.first_content_timeout_ms = firstMs
  else delete retryPolicy.first_content_timeout_ms

  const idleMs = parseOptionalInt(
    state.streamIdleTimeoutMs,
    '流式空闲超时(ms)',
    1_000,
    1_800_000
  )
  if (idleMs !== undefined) retryPolicy.stream_idle_timeout_ms = idleMs
  else delete retryPolicy.stream_idle_timeout_ms

  if (state.retryOnAmbiguous) retryPolicy.retry_on_ambiguous = true
  else delete retryPolicy.retry_on_ambiguous

  return { requestPolicy, retryPolicy }
}
