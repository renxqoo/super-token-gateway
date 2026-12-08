import { useMemo } from 'react'
import { z } from 'zod'
import { useQuery } from '@tanstack/react-query'
import { currenciesApi } from '@/api'
import { localInputToIso } from '@/lib/datetime'
import { requiredText } from '@/lib/validation'

export const SETTLEMENT_MAX_MINOR = 999_999_999_999_999n

export type CurrencyMinorDigitsState = {
  map: ReadonlyMap<string, number>
  isPending: boolean
  isError: boolean
}

export type MinorDigitsResolution =
  | { status: 'ready'; digits: number | null }
  | { status: 'loading' }
  | { status: 'error' }

export function useCurrencyMinorDigitsMap(): CurrencyMinorDigitsState {
  const query = useQuery({
    queryKey: ['currencies'],
    queryFn: currenciesApi.list,
  })
  const items = query.data?.items
  const map = useMemo(() => {
    const next = new Map<string, number>()
    for (const item of items ?? []) {
      next.set(item.code, item.minor_digits)
    }
    return next
  }, [items])
  return useMemo(
    () => ({ map, isPending: query.isPending, isError: query.isError }),
    [map, query.isPending, query.isError]
  )
}

export function resolveMinorDigitsState(
  currency: string,
  state: CurrencyMinorDigitsState,
  fallback?: { currency: string; digits: number | null }
): MinorDigitsResolution {
  if (fallback && currency === fallback.currency) {
    return { status: 'ready', digits: fallback.digits }
  }
  if (state.isError) return { status: 'error' }
  if (state.isPending) return { status: 'loading' }
  return { status: 'ready', digits: state.map.get(currency) ?? null }
}

export function minorDigitsResolutionError(
  resolution: MinorDigitsResolution
): string | null {
  if (resolution.status === 'loading') return '正在加载币种精度，请稍候再试'
  if (resolution.status === 'error') return '无法加载币种精度，请刷新后重试'
  return null
}

export function moneyInputSuffix(
  currency: string,
  resolution: MinorDigitsResolution
) {
  if (!currency) return undefined
  if (resolution.status !== 'ready') return currency
  return resolution.digits === null ? `${currency} 最小货币单位` : currency
}

export const currencyCode = (label: string) =>
  z.string().regex(/^[A-Z]{3,8}$/, `请选择${label}`)

export const channelReference = (label: string) =>
  requiredText(label, 200).regex(
    /^[a-z][a-z0-9_-]{0,31}:\S+$/,
    '格式为“渠道标识:渠道单号”，如 wechat:4200001234，渠道标识用小写字母开头'
  )

export const requiredTime = z.string().transform((value, ctx) => {
  const iso = localInputToIso(value)
  if (iso) return iso
  ctx.addIssue({ code: 'custom', message: '请填写有效时间' })
  return z.NEVER
})
