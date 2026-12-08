import { useId, useState } from 'react'
import { SERVICE_POINTS } from '@gateway/kernel'
import type { CustomPointPackage } from '@/api/point-purchases'
import { formatMinorPrice, parseMinorPrice, pointsForMinor } from '@/lib/money'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Amount } from '@/components/display/amount'

function amountProblem(offer: CustomPointPackage, minor: string | null) {
  const digits = offer.payment_minor_digits
  const price = (value: string) =>
    formatMinorPrice(value, offer.payment_currency, digits)
  if (minor === null)
    return digits
      ? `请输入正确的金额，最多 ${digits} 位小数`
      : '请输入正确的金额，只能填写整数'
  if (BigInt(minor) < BigInt(offer.min_payment_minor))
    return `单笔不低于 ${price(offer.min_payment_minor)}`
  if (BigInt(minor) > BigInt(offer.max_payment_minor))
    return `单笔不超过 ${price(offer.max_payment_minor)}`
  return null
}

export function CustomPointOffer({
  offer,
  disabled,
  onPurchase,
}: {
  offer: CustomPointPackage
  disabled: boolean
  onPurchase: (minor: string) => Promise<unknown>
}) {
  const inputId = useId()
  const [value, setValue] = useState('')
  const currency = offer.payment_currency
  const digits = offer.payment_minor_digits
  const minor = parseMinorPrice(value, digits)
  const problem = value.trim() ? amountProblem(offer, minor) : null
  const ready = minor !== null && problem === null
  const unit = parseMinorPrice('1', digits) ?? '0'
  return (
    <form
      className='space-y-2 rounded-md border p-3 text-sm'
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready) return
        onPurchase(minor).then(
          () => setValue(''),
          () => undefined
        )
      }}
    >
      <div className='font-medium'>{offer.name}</div>
      <div className='text-muted-foreground'>
        单笔 {formatMinorPrice(offer.min_payment_minor, currency, digits)} –{' '}
        {formatMinorPrice(offer.max_payment_minor, currency, digits)}，1{' '}
        {currency} ={' '}
        <Amount
          atoms={pointsForMinor(digits, unit, offer.anchor)}
          currency={SERVICE_POINTS}
        />
      </div>
      <Label htmlFor={inputId}>充值金额（{currency}）</Label>
      <div className='flex gap-2'>
        <Input
          id={inputId}
          inputMode='decimal'
          autoComplete='off'
          value={value}
          aria-invalid={problem !== null}
          onChange={(event) => setValue(event.target.value)}
        />
        <Button
          type='submit'
          size='sm'
          disabled={disabled || !ready}
          aria-label={`购买${offer.name}`}
        >
          购买
        </Button>
      </div>
      {problem ? (
        <p className='text-destructive'>{problem}</p>
      ) : (
        ready && (
          <p className='text-muted-foreground'>
            可得{' '}
            <Amount
              atoms={pointsForMinor(digits, minor, offer.anchor)}
              currency={SERVICE_POINTS}
            />
          </p>
        )
      )}
    </form>
  )
}
