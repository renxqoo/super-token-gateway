import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { upstreamApi } from '@/api'
import { type Channel } from '@/api/upstream'
import { describeError } from '@/lib/api-error'
import { useApiMutation } from '@/hooks/use-api-mutation'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ErrorAlert } from '@/components/display/error-alert'
import { testChannelConnection } from './channel-test'
import { OnboardingSteps } from './onboarding-steps'

export function VerifyChannelDialog({
  channel,
  onClose,
  onEdit,
  onEnabled,
}: {
  channel: Channel
  onClose: () => void
  onEdit: () => void
  onEnabled: () => void
}) {
  const [model, setModel] = useState('')
  const accounting = useQuery({
    queryKey: ['upstream-account-accounting', channel.accountId],
    queryFn: () => upstreamApi.listAccountingConnections(channel.accountId),
    enabled: !!channel.accountId,
  })
  const canVerifyBalance = accounting.data?.items.some(
    (item) =>
      item.active &&
      item.channel_id === channel.id &&
      item.balance &&
      item.balance.auth?.scheme !== 'none'
  )
  const queryClient = useQueryClient()
  const test = useMutation({
    mutationFn: testChannelConnection,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['channels'] })
      void queryClient.invalidateQueries({ queryKey: ['upstream-accounts'] })
    },
  })
  const result = test.data?.data
  const verifiedRevision = test.isIdle
    ? channel.verifiedConnectionRevision
    : result?.verified_connection_revision
  const enable = useApiMutation({
    mutationFn: async () => {
      const result = await upstreamApi.updateChannel(channel.id, {
        state: 'ACTIVE',
        expected_connection_revision:
          verifiedRevision ?? channel.connectionRevision,
      })
      const { data } = result
      return {
        ...result,
        pending:
          result.pending ||
          data.state !== 'ACTIVE' ||
          data.syncStatus !== 'SYNCED',
      }
    },
    successText: '渠道已启用',
    pendingText: '渠道启用正在同步，请在账户详情查看进度',
    inlineError: true,
    refresh: ['channels', 'channel-health', 'upstream-accounts'],
    onDone: ({ pending }) => {
      if (!pending) onEnabled()
    },
  })
  const needsRetest =
    enable.isError &&
    describeError(enable.error).code === 'channel_verification_required'
  const resumingEnable = channel.pendingState === 'ACTIVE' && !needsRetest
  const verified =
    !needsRetest &&
    verifiedRevision === channel.connectionRevision &&
    channel.connectionRevision > 0
  const busy = test.isPending || enable.isPending
  const probe = result?.probe
  const modelListUnavailable =
    probe?.probe_method === 'GET' &&
    probe.reachable &&
    (probe.http_status === 404 ||
      probe.http_status === 405 ||
      (probe.http_status === 200 && !probe.ok))
  const chatResultUnknown =
    probe?.probe_method === 'POST' && probe.http_status == null
  function runTest(balance = false) {
    enable.reset()
    test.mutate({ channelId: channel.id, upstreamModel: model, balance })
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle>测试并启用渠道</DialogTitle>
          <DialogDescription asChild>
            <div>
              <OnboardingSteps current='测试并启用' />
              <p>
                {channel.name} · {channel.baseUrl}
              </p>
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className='space-y-3'>
          {resumingEnable ? (
            <Alert role='status'>
              <AlertTitle>上次启用结果待确认</AlertTitle>
              <AlertDescription>可以重试确认同一次启用。</AlertDescription>
            </Alert>
          ) : (
            <>
              <div className='space-y-2'>
                <Label htmlFor='onboarding-probe-model'>
                  上游探测模型（选填）
                </Label>
                <Input
                  id='onboarding-probe-model'
                  aria-describedby='onboarding-probe-note'
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  disabled={busy}
                />
                <p
                  id='onboarding-probe-note'
                  className='text-xs text-muted-foreground'
                >
                  留空查询模型列表。填写模型名会发送最小对话，可能消耗上游额度。
                </p>
              </div>
              <div className='flex flex-wrap gap-2'>
                <Button
                  variant='outline'
                  disabled={busy}
                  onClick={() => runTest()}
                >
                  {test.isPending ? '测试中…' : '测试连接'}
                </Button>
                {canVerifyBalance && (
                  <Button
                    variant='outline'
                    disabled={busy}
                    onClick={() => runTest(true)}
                  >
                    使用余额接口验证
                  </Button>
                )}
              </div>
            </>
          )}
          {test.isError && <ErrorAlert error={test.error} />}
          {verified && !resumingEnable && (
            <Alert role='status'>
              <AlertTitle>
                {test.variables?.balance ? '余额接口验证通过' : '连接测试通过'}
              </AlertTitle>
            </Alert>
          )}
          {result && !verified && !needsRetest && (
            <Alert variant='destructive'>
              <AlertTitle>
                {modelListUnavailable
                  ? '上游可达，仍需验证'
                  : chatResultUnknown
                    ? '对话探测结果未确认'
                    : '渠道尚未通过验证'}
              </AlertTitle>
              <AlertDescription>
                {modelListUnavailable
                  ? '此渠道未返回模型列表。可指定模型执行对话探测，或使用已配置的余额接口验证。'
                  : chatResultUnknown
                    ? '上游可能已执行并计费。请先核对上游日志再重试。'
                    : result.ok
                      ? '测试与当前保存的配置版本不一致。请同步完成后重新测试。'
                      : (probe?.error ??
                        (probe?.http_status
                          ? `上游返回 HTTP ${probe.http_status}`
                          : '检查渠道配置后重试。'))}
              </AlertDescription>
            </Alert>
          )}
          {enable.isError && <ErrorAlert error={enable.error} write />}
        </div>
        <DialogFooter>
          <Button variant='ghost' disabled={busy} onClick={onClose}>
            稍后继续
          </Button>
          <Button variant='outline' disabled={busy} onClick={onEdit}>
            修改渠道配置
          </Button>
          <Button
            disabled={busy || (!verified && !resumingEnable)}
            onClick={() => enable.mutate()}
          >
            {enable.isPending
              ? '启用中…'
              : resumingEnable
                ? '重试确认启用'
                : '启用渠道'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
