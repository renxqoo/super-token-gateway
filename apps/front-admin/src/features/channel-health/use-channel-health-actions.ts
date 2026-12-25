import { useMutation, useQueryClient } from '@tanstack/react-query'
import { channelHealthApi } from '@/api'
import { toast } from 'sonner'
import { type ChannelHealthSummaryItem } from '@/api/channel-health'
import { describeError } from '@/lib/api-error'

export function useChannelHealthActions({
  onResetComplete,
}: {
  onResetComplete: () => void
}) {
  const queryClient = useQueryClient()

  function invalidateAll() {
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-summary'],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-events'],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-drawer-events'],
    })
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-timeseries'],
    })
    void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
  }

  const probeMutation = useMutation({
    mutationFn: (channel: ChannelHealthSummaryItem) =>
      channelHealthApi.testChannel(channel.channel_id, { mode: 'models' }),
    onSuccess: ({ data }, channel) => {
      if (data.ok) {
        toast.success(
          `${channel.channel_name} 连通性正常（HTTP ${data.http_status ?? 200} · ${data.latency_ms}ms${data.models_count != null ? ` · ${data.models_count} 模型` : ''}）`
        )
      } else {
        toast.warning(
          `${channel.channel_name} 探测异常：${data.error_message ?? data.error_code ?? `HTTP ${data.http_status ?? 'ERR'}`}`
        )
      }
      invalidateAll()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const resetCircuitMutation = useMutation({
    mutationFn: (channel: ChannelHealthSummaryItem) =>
      channelHealthApi.resetCircuit(channel.channel_id),
    onSuccess: ({ data }, channel) => {
      toast.success(
        `${channel.channel_name} 熔断已解除，重置 ${data.reset_keys} 个密钥冷却状态（配置纪元 #${data.config_epoch}）`
      )
      onResetComplete()
      invalidateAll()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return { probeMutation, resetCircuitMutation }
}
