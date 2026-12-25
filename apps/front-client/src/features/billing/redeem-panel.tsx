import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { commerceApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import { ErrorAlert } from '@gateway/console-ui/display/error-alert'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Gift } from 'lucide-react'
import { toast } from 'sonner'
import { type RedeemResult } from '@/api/commerce'

type RedeemPanelProps = {
  orgId: string
  isPersonal?: boolean
  canManageBilling: boolean
}

export function RedeemPanel({
  orgId,
  isPersonal = false,
  canManageBilling,
}: RedeemPanelProps) {
  const queryClient = useQueryClient()
  const [code, setCode] = useState('')
  const [claimed, setClaimed] = useState<RedeemResult | null>(null)
  const walletLabel = isPersonal ? '账户钱包' : '组织钱包'

  const redeemMutation = useMutation({
    mutationFn: (rawCode: string) =>
      commerceApi.claimRedeemCode(orgId, { code: rawCode }),
    onSuccess: ({ data }) => {
      setClaimed(data)
      setCode('')
      toast.success(`兑换码领取成功，赠金已入账至${walletLabel}`)
      void queryClient.invalidateQueries({ queryKey: ['client-wallet', orgId] })
      void queryClient.invalidateQueries({
        queryKey: ['client-transactions', orgId],
      })
    },
  })

  return (
    <SectionCard
      title='兑换码领取'
      description={`输入平台发放的兑换码（例如 STG-XXXX-XXXX-XXXX），领取的赠金将立即计入当前${walletLabel}。`}
    >
      {!canManageBilling ? (
        <Alert>
          <AlertTitle>仅组织所有者或管理员可领取兑换码</AlertTitle>
          <AlertDescription>
            请联系组织所有者或管理员执行兑换操作。
          </AlertDescription>
        </Alert>
      ) : (
        <div className='max-w-lg space-y-4'>
          <form
            className='flex flex-wrap items-end gap-2'
            onSubmit={(event) => {
              event.preventDefault()
              const trimmed = code.trim()
              if (trimmed.length >= 4 && !redeemMutation.isPending) {
                redeemMutation.mutate(trimmed)
              }
            }}
          >
            <div className='grid min-w-56 flex-1 gap-1.5'>
              <Label htmlFor='redeem-code-input'>兑换码</Label>
              <Input
                id='redeem-code-input'
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder='STG-ABCD-EFGH-JKLM'
                className='font-mono uppercase'
              />
            </div>
            <Button
              type='submit'
              disabled={code.trim().length < 4 || redeemMutation.isPending}
            >
              <Gift />
              {redeemMutation.isPending ? '兑换中…' : '立即兑换'}
            </Button>
          </form>

          {redeemMutation.isError && (
            <ErrorAlert error={redeemMutation.error} write />
          )}

          {claimed && (
            <Alert data-testid='redeem-success-alert'>
              <AlertTitle>兑换成功</AlertTitle>
              <AlertDescription>
                已向当前{walletLabel}入账赠金{' '}
                <strong className='font-mono'>
                  <Amount
                    atoms={claimed.grant_atoms}
                    currency={claimed.currency}
                  />
                </strong>
                （领取时间：{formatDateTime(claimed.claimed_at)}）。
              </AlertDescription>
            </Alert>
          )}
        </div>
      )}
    </SectionCard>
  )
}
