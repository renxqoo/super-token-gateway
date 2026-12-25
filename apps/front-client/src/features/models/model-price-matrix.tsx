import {
  currencyBadgeLabel,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import { type SettlementCurrency } from '@gateway/kernel'
import { Clock, Sparkles } from 'lucide-react'
import {
  type MarketplaceModelPricing,
  type PublicTimeWindowModifierView,
} from '@/api/marketplace'
import {
  buildDisplayFallbackCard,
  isDiscountModifier,
  sortRateCards,
} from './model-pricing'
import {
  formatModifierMultiplier,
  formatTimeWindow,
  operationLabel,
} from './model-pricing-format'
import { RateCardBlock } from './rate-card-block'

type ModelPriceMatrixProps = {
  pricing: MarketplaceModelPricing | null
  orgCurrency: SettlementCurrency
  currencies?: CurrencyCatalog
  isPersonal?: boolean
}

function TimeWindowModifierCard({
  modifier,
}: {
  modifier: PublicTimeWindowModifierView
}) {
  const discount = isDiscountModifier(modifier)
  return (
    <div
      data-testid={`time-window-modifier-${modifier.id}`}
      className={
        modifier.active_now
          ? 'space-y-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/5 p-3'
          : 'space-y-1.5 rounded-md border bg-muted/20 p-3'
      }
    >
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <span className='text-sm font-medium'>{modifier.name}</span>
          {modifier.active_now ? (
            <Badge className='gap-1 bg-emerald-600 text-[11px] text-white hover:bg-emerald-600'>
              <Sparkles className='size-3' />
              {discount ? '闲时优惠生效中' : '当前生效中'}
            </Badge>
          ) : (
            <Badge variant='outline' className='text-[11px]'>
              非当前时段
            </Badge>
          )}
        </div>
        <Badge
          variant={modifier.active_now ? 'secondary' : 'outline'}
          className='font-mono text-xs'
        >
          {formatModifierMultiplier(modifier)}
        </Badge>
      </div>
      <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground'>
        {modifier.time_windows.map((tw, idx) => (
          <span key={idx} className='inline-flex items-center gap-1 font-mono'>
            <Clock className='size-3 shrink-0' />
            {formatTimeWindow(tw)}
          </span>
        ))}
        {modifier.match.operation && modifier.match.operation !== '*' && (
          <span>适用操作：{operationLabel(modifier.match.operation)}</span>
        )}
        {modifier.match.execution_mode && (
          <span>执行模式：{modifier.match.execution_mode}</span>
        )}
      </div>
    </div>
  )
}

export function ModelPriceMatrix({
  pricing,
  orgCurrency,
  currencies,
  isPersonal = false,
}: ModelPriceMatrixProps) {
  const cards = pricing?.rate_cards?.length
    ? sortRateCards(pricing.rate_cards, orgCurrency)
    : (() => {
        const fallback = buildDisplayFallbackCard(pricing, currencies)
        return fallback ? [fallback] : []
      })()

  const modifiers = pricing?.time_window_modifiers ?? []
  const fxApplied = Boolean(pricing?.customer_rates?.fx_applied)
  const sourceCurrency = pricing?.customer_rates?.source_currency
  const scopeLabel = isPersonal ? '账户' : '组织'

  return (
    <SectionCard
      title='多模态价格矩阵'
      description={
        cards.length === 0
          ? '该模型暂未发布公开价目表。'
          : fxApplied && sourceCurrency
            ? `当前${scopeLabel}结算币种为 ${currencyBadgeLabel(orgCurrency, currencies)}，平台已自动按生效汇率将 ${sourceCurrency} 价卡折算结算。`
            : `按操作与规格展示全部生效价卡（当前${scopeLabel}币种：${currencyBadgeLabel(orgCurrency, currencies)}）。`
      }
    >
      <div className='space-y-4'>
        {modifiers.length > 0 && (
          <div className='space-y-2'>
            <div className='text-xs font-semibold text-foreground'>
              峰谷与时段调价规则
            </div>
            <div className='space-y-2'>
              {modifiers.map((mod) => (
                <TimeWindowModifierCard key={mod.id} modifier={mod} />
              ))}
            </div>
          </div>
        )}

        {cards.length === 0 ? (
          <p className='text-sm text-muted-foreground'>暂未配置计费单价。</p>
        ) : (
          <div className='space-y-3'>
            {cards.map((card) => (
              <RateCardBlock
                key={card.id}
                card={card}
                orgCurrency={orgCurrency}
                currencies={currencies}
                isPersonal={isPersonal}
              />
            ))}
          </div>
        )}
      </div>
    </SectionCard>
  )
}
