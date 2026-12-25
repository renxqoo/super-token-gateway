import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { channelHealthApi, channelsApi } from '@/api'
import { toast } from 'sonner'
import { type ChannelHealthSummaryItem } from '@/api/channel-health'
import { type Channel } from '@/api/channels'
import { describeError } from '@/lib/api-error'
import { type ChannelTestOutcome } from './channel-table-cells'

export function isAutoDisabledOrBroken(
  channel: Channel,
  health?: ChannelHealthSummaryItem
): boolean {
  return (
    !channel.enabled ||
    Boolean(channel.auto_disabled_reason) ||
    health?.status === 'open' ||
    health?.status === 'auto_disabled'
  )
}

function addToSet(prev: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(prev)
  next.add(id)
  return next
}

function removeFromSet(prev: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(prev)
  next.delete(id)
  return next
}

export function useChannelsActions({ onDeleted }: { onDeleted: () => void }) {
  const queryClient = useQueryClient()
  const [testingChannelIds, setTestingChannelIds] = useState<Set<string>>(
    () => new Set()
  )
  const [refreshingChannelIds, setRefreshingChannelIds] = useState<Set<string>>(
    () => new Set()
  )
  const [testResults, setTestResults] = useState<
    Record<string, ChannelTestOutcome>
  >({})

  function invalidateChannelDependents() {
    void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
    void queryClient.invalidateQueries({
      queryKey: ['admin-channel-health-summary'],
    })
    void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
    void queryClient.invalidateQueries({ queryKey: ['admin-routes'] })
  }

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      channelsApi.update(id, { enabled }),
    onSuccess: () => {
      toast.success('渠道状态已更新')
      invalidateChannelDependents()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => channelsApi.remove(id),
    onSuccess: () => {
      toast.success('渠道已删除')
      onDeleted()
      invalidateChannelDependents()
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const testMutation = useMutation({
    mutationFn: (channelId: string) => channelHealthApi.testChannel(channelId),
    onMutate: (channelId) =>
      setTestingChannelIds((prev) => addToSet(prev, channelId)),
    onSuccess: ({ data }, channelId) => {
      setTestResults((prev) => ({
        ...prev,
        [channelId]: { kind: 'result', data },
      }))
      if (data.ok) {
        const modelsPart =
          typeof data.models_count === 'number'
            ? ` · 发现 ${data.models_count} 个模型`
            : ''
        toast.success(
          `渠道连通正常（HTTP ${data.http_status ?? 200} · ${data.latency_ms}ms${modelsPart}）`
        )
      } else {
        toast.error(
          `渠道测活失败（HTTP ${data.http_status ?? '—'}）：${data.error_message ?? data.error_code ?? '未知错误'}`
        )
      }
    },
    onError: (err, channelId) => {
      const info = describeError(err)
      setTestResults((prev) => ({
        ...prev,
        [channelId]: {
          kind: 'error',
          message: info.message,
          code: info.code,
        },
      }))
      toast.error(info.message)
    },
    onSettled: (_data, _err, channelId) =>
      setTestingChannelIds((prev) => removeFromSet(prev, channelId)),
  })

  const refreshBalanceMutation = useMutation({
    mutationFn: (channelId: string) =>
      channelHealthApi.refreshBalance(channelId),
    onMutate: (channelId) =>
      setRefreshingChannelIds((prev) => addToSet(prev, channelId)),
    onSuccess: ({ data }) => {
      if (data.upstream_balance_snapshot.status === 'ok') {
        toast.success('上游余额已刷新')
      } else if (data.upstream_balance_snapshot.status === 'unsupported') {
        toast.info('当前供应商暂不支持上游余额查询')
      } else {
        toast.error(
          data.upstream_balance_snapshot.error_message ?? '上游余额刷新失败'
        )
      }
      void queryClient.invalidateQueries({ queryKey: ['admin-channels'] })
    },
    onError: (err) => toast.error(describeError(err).message),
    onSettled: (_data, _err, channelId) =>
      setRefreshingChannelIds((prev) => removeFromSet(prev, channelId)),
  })

  return {
    testingChannelIds,
    refreshingChannelIds,
    testResults,
    toggleMutation,
    deleteMutation,
    testMutation,
    refreshBalanceMutation,
  }
}
