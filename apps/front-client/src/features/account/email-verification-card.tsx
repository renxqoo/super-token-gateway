import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { authApi } from '@/api'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { MailCheck } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'

export function EmailVerificationCard({ email }: { email: string }) {
  const queryClient = useQueryClient()
  const [token, setToken] = useState('')
  const [sentInfo, setSentInfo] = useState<string | null>(null)

  const requestMutation = useMutation({
    mutationFn: () => authApi.requestEmailVerification(),
    onSuccess: ({ data }) => {
      setSentInfo(
        `验证邮件已入队投递至 ${email}（任务 ${data.mail_job_id.slice(0, 8)}…，24 小时内有效）。`
      )
      toast.success('验证邮件已发送')
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const confirmMutation = useMutation({
    mutationFn: () => {
      if (token.trim().length < 16) {
        throw new Error('请粘贴完整的邮箱验证令牌')
      }
      return authApi.confirmEmailVerification(token.trim())
    },
    onSuccess: () => {
      toast.success('邮箱验证成功')
      setToken('')
      setSentInfo(null)
      void queryClient.invalidateQueries({ queryKey: ['client-me'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  return (
    <SectionCard
      title='邮箱地址尚未验证'
      description={`验证 ${email} 以提升账号安全等级并确保告警与账单邮件正常触达。`}
      actions={
        <Button
          type='button'
          size='sm'
          disabled={requestMutation.isPending}
          onClick={() => requestMutation.mutate()}
        >
          <MailCheck className='size-4' />
          {requestMutation.isPending ? '发送中…' : '发送验证邮件'}
        </Button>
      }
    >
      <div className='space-y-3'>
        {sentInfo && (
          <Alert>
            <AlertTitle>验证邮件已入队</AlertTitle>
            <AlertDescription className='text-xs'>{sentInfo}</AlertDescription>
          </Alert>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault()
            confirmMutation.mutate()
          }}
          className='flex flex-wrap items-end gap-2'
        >
          <div className='grid min-w-64 flex-1 gap-1.5'>
            <Label htmlFor='acc-verify-token'>输入邮件中的验证令牌</Label>
            <Input
              id='acc-verify-token'
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder='粘贴收到的验证令牌完成验证…'
              className='font-mono text-xs'
            />
          </div>
          <Button
            type='submit'
            variant='outline'
            disabled={confirmMutation.isPending || token.trim().length < 16}
          >
            {confirmMutation.isPending ? '验证中…' : '确认验证'}
          </Button>
        </form>
      </div>
    </SectionCard>
  )
}
