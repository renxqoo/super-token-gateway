import { parityApi } from '@/api'

export function testChannelConnection({
  channelId,
  upstreamModel,
  balance = false,
}: {
  channelId: string
  upstreamModel?: string
  balance?: boolean
}) {
  const model = upstreamModel?.trim()
  return parityApi.testChannel(channelId, {
    mode: 'live',
    ...(balance
      ? { probe_mode: 'balance' }
      : model
        ? {
            probe_mode: 'chat_minimal',
            upstream_model: model,
            timeout_ms: 20_000,
          }
        : { probe_mode: 'models' }),
  })
}
