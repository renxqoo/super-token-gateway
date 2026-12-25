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
import { Copy, KeyRound } from 'lucide-react'
import { toast } from 'sonner'
import { type CreateApiKeyResponse } from '@/api/keys'

export function SecretRevealDialog({
  created,
  onClose,
}: {
  created: CreateApiKeyResponse
  onClose: () => void
}) {
  const secretKey = created.secret_key
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className='overflow-hidden sm:max-w-lg'
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => event.preventDefault()}
      >
        <DialogHeader className='min-w-0'>
          <DialogTitle className='flex items-center gap-2'>
            <KeyRound className='size-4 shrink-0 text-primary' />
            保存你的新 API Key
          </DialogTitle>
          <DialogDescription className='break-words'>
            密钥「{created.api_key.name}
            」已创建。完整明文密钥仅在此处展示一次，关闭后将无法再次查看。
          </DialogDescription>
        </DialogHeader>
        <Alert className='min-w-0 overflow-hidden'>
          <AlertTitle>请立即复制并安全保存</AlertTitle>
          <AlertDescription className='mt-2 min-w-0'>
            <div className='flex w-full min-w-0 items-start gap-2 rounded-md border bg-muted/40 px-2.5 py-2'>
              <code className='min-w-0 flex-1 font-mono text-xs break-all select-all'>
                {secretKey}
              </code>
              <Button
                type='button'
                size='icon'
                variant='ghost'
                className='size-6 shrink-0'
                aria-label={`复制 ${secretKey}`}
                onClick={() => {
                  void navigator.clipboard
                    .writeText(secretKey)
                    .then(() => toast.success('密钥已复制'))
                    .catch(() => toast.error('复制失败，请手动选择文本复制'))
                }}
              >
                <Copy className='size-3.5' />
              </Button>
            </div>
          </AlertDescription>
        </Alert>
        <DialogFooter>
          <Button onClick={onClose}>我已安全保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
