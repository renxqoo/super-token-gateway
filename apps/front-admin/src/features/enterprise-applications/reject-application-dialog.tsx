import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { enterpriseApplicationsApi } from '@/api'
import { Alert, AlertDescription } from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@gateway/console-ui/ui/dialog'
import { Label } from '@gateway/console-ui/ui/label'
import { Textarea } from '@gateway/console-ui/ui/textarea'
import { toast } from 'sonner'
import { type AdminEnterpriseApplication } from '@/api/enterprise-applications'
import { describeError } from '@/lib/api-error'

export function RejectApplicationDialog({
  application,
  onClose,
}: {
  application: AdminEnterpriseApplication
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!reason.trim()) throw new Error('请填写驳回原因')
      return enterpriseApplicationsApi.reject(application.id, {
        review_note: reason.trim(),
      })
    },
    onSuccess: () => {
      toast.success('已驳回组织开通申请')
      void queryClient.invalidateQueries({
        queryKey: ['admin-enterprise-applications'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='sm:max-w-[480px]'>
        <DialogHeader>
          <DialogTitle>驳回组织开通申请</DialogTitle>
          <DialogDescription>{application.company_name}</DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          {error && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className='grid gap-1.5'>
            <Label htmlFor='reject-reason'>驳回原因（将展示给申请人）</Label>
            <Textarea
              id='reject-reason'
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder='请说明驳回原因，例如：请补充准确的开票抬头与税号'
            />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              variant='destructive'
              disabled={mutation.isPending}
            >
              {mutation.isPending ? '提交中…' : '确认驳回'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
