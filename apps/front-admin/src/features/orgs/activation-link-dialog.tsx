import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Copy, MailCheck } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminCreateOrgActivation } from '@/api/orgs'

export function ActivationLinkDialog({
  organizationName,
  ownerEmail,
  activation,
  onClose,
}: {
  organizationName: string
  ownerEmail: string
  activation: AdminCreateOrgActivation
  onClose: () => void
}) {
  const activationUrl = activation.activation_url

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className='overflow-hidden sm:max-w-[560px]'
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => event.preventDefault()}
      >
        <DialogHeader className='min-w-0'>
          <DialogTitle className='flex items-center gap-2'>
            <MailCheck
              className='size-4 shrink-0 text-[var(--brand-primary)]'
              aria-hidden='true'
            />
            <span>客户已创建，激活链接已入队发送</span>
          </DialogTitle>
          <DialogDescription className='break-words'>
            已为「{organizationName}」创建账号（{ownerEmail}
            ），并入队激活邮件。客户点击链接后即可自主设置密码并完成邮箱激活。
          </DialogDescription>
        </DialogHeader>
        <div className='min-w-0 space-y-3 overflow-hidden'>
          <Alert className='min-w-0 overflow-hidden border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info)]'>
            <AlertTitle className='text-[13px] font-semibold'>
              一次性激活链接（72 小时有效）
            </AlertTitle>
            <AlertDescription className='mt-2 min-w-0 space-y-2.5 text-[12px] text-[var(--text-secondary)]'>
              <p>
                若平台尚未配置
                SMTP，可直接复制下方链接发送给客户；关闭弹窗后将无法再次查看明文链接。
              </p>
              <div className='flex w-full min-w-0 items-start gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5'>
                <code className='font-mono-tabular min-w-0 flex-1 text-[12px] leading-relaxed break-all text-[var(--text-primary)] select-all'>
                  {activationUrl}
                </code>
                <Button
                  type='button'
                  size='icon'
                  variant='outline'
                  className='size-7 shrink-0'
                  aria-label={`复制 ${activationUrl}`}
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(activationUrl)
                      .then(() => toast.success('激活链接已复制'))
                      .catch(() => toast.error('复制失败，请手动选择文本复制'))
                  }}
                >
                  <Copy className='size-3.5' aria-hidden='true' />
                </Button>
              </div>
              <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                过期时间：{formatDateTime(activation.expires_at)}
              </div>
            </AlertDescription>
          </Alert>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>完成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
