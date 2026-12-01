import { z } from 'zod'
import { financeApi } from '@/api'
import { type Charge } from '@/api/finance'
import { formatAtoms } from '@/lib/money'
import { amount, reasonSchema, referenceSchema } from '@/lib/validation'
import { FormDialog, TextField, TextareaField } from '@/components/form'
import { createReference } from '@/features/shared/external-reference'

type ChargeDialogProps = { charge: Charge; onClose: () => void }

const refundSchema = z.object({
  amount_decimal: amount('退款金额'),
  external_ref: referenceSchema,
  reason: reasonSchema,
})

const adjustmentSchema = z.object({
  delta_decimal: amount('调整金额', { allowNegative: true }),
  external_ref: referenceSchema,
  reason: reasonSchema,
})

const refresh = [
  'charges',
  'request',
  'wallet',
  'transactions',
  'ledger-entries',
  'summary',
]
const referenceHint = '用于防止重复入账。重试同一笔操作时请勿修改。'

export function RefundDialog({ charge, onClose }: ChargeDialogProps) {
  return (
    <FormDialog
      title='费用退款'
      description={`客户费用 ${formatAtoms(charge.customer_atoms)} ${charge.currency}，已退款 ${formatAtoms(charge.refunded_atoms)} ${charge.currency}。`}
      schema={refundSchema}
      defaultValues={{
        amount_decimal: '',
        external_ref: createReference('refund'),
        reason: '',
      }}
      submitText='确认退款'
      destructive
      successText='退款成功'
      refresh={refresh}
      onSubmit={(values) => financeApi.refundCharge(charge.id, values)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='amount_decimal'
            label='退款金额'
            suffix={charge.currency}
          />
          <TextField
            control={control}
            name='external_ref'
            label='外部参考号'
            description={referenceHint}
          />
          <div className='full'>
            <TextareaField control={control} name='reason' label='原因' />
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function ChargeAdjustDialog({ charge, onClose }: ChargeDialogProps) {
  return (
    <FormDialog
      title='费用调账'
      description='正数会增加客户费用并直接计入欠款，可能导致钱包冻结，企业费用不能增加。负数按退款处理。正负方向与钱包调账相反。'
      schema={adjustmentSchema}
      defaultValues={{
        delta_decimal: '',
        external_ref: createReference('charge-adjust'),
        reason: '',
      }}
      submitText='确认调账'
      destructive
      successText='费用已调账'
      refresh={refresh}
      onSubmit={(values) => financeApi.adjustCharge(charge.id, values)}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <TextField
            control={control}
            name='delta_decimal'
            label='调整金额'
            description='正数多收，负数退款。'
            suffix={charge.currency}
          />
          <TextField
            control={control}
            name='external_ref'
            label='外部参考号'
            description={referenceHint}
          />
          <div className='full'>
            <TextareaField control={control} name='reason' label='原因' />
          </div>
        </>
      )}
    </FormDialog>
  )
}
