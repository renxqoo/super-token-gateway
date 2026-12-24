import { type Dispatch, type SetStateAction, useEffect } from 'react'
import { type QueryClient } from '@tanstack/react-query'
import { billingApi } from '@/api'
import { type PlaygroundUsage } from '@gateway/ai/playground'
import { type UsageCharge } from '@/api/billing'
import { formatCurrencyAtoms, type CurrencyCatalog } from '@/lib/money'
import { type MessageTurn, type RunResult } from './playground-types'

function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function fetchSettledChargeByRequestId(
  orgId: string,
  requestId: string,
  signal: AbortSignal
): Promise<UsageCharge | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) return null
    try {
      const response = await billingApi.listUsageCharges(orgId, { limit: 20 })
      const matched = response.items.find(
        (item) => item.request_id === requestId
      )
      if (matched) return matched
    } catch {
      return null
    }
    if (attempt === 0) {
      try {
        await abortableDelay(600, signal)
      } catch {
        return null
      }
    }
  }
  return null
}

function usageFromSettledCharge(charge: UsageCharge): PlaygroundUsage {
  const inputTokens = Number(charge.input_tokens)
  const outputTokens = Number(charge.output_tokens)
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
  }
}

export function scheduleSettledChargeHydration({
  orgId,
  requestId,
  catalog,
  controllers,
  setPane,
  setHistory,
  syncHistory,
}: {
  orgId: string
  requestId: string
  catalog: CurrencyCatalog
  controllers: Set<AbortController>
  setPane: Dispatch<SetStateAction<RunResult>>
  setHistory: Dispatch<SetStateAction<MessageTurn[]>>
  syncHistory: boolean
}) {
  const controller = new AbortController()
  controllers.add(controller)
  void fetchSettledChargeByRequestId(orgId, requestId, controller.signal)
    .then((matched) => {
      if (!matched || controller.signal.aborted) return
      const settledCost = formatCurrencyAtoms(
        matched.customer_cost_atoms,
        matched.customer_currency,
        { catalog }
      )
      const chargeUsage = usageFromSettledCharge(matched)
      setPane((prev) =>
        prev.requestId === requestId
          ? {
              ...prev,
              cost: settledCost,
              costEstimated: false,
              usage: prev.usage ?? chargeUsage,
            }
          : prev
      )
      if (syncHistory) {
        setHistory((prev) =>
          prev.map((turn) =>
            turn.role === 'assistant' && turn.requestId === requestId
              ? {
                  ...turn,
                  cost: settledCost,
                  costEstimated: false,
                  usage: turn.usage ?? chargeUsage,
                }
              : turn
          )
        )
      }
    })
    .finally(() => {
      controllers.delete(controller)
    })
}

export function useRevokeObjectUrl(url: string | null | undefined) {
  useEffect(() => {
    if (url) return () => URL.revokeObjectURL(url)
  }, [url])
}

const PLAYGROUND_INVALIDATION_KEYS = [
  'client-wallet',
  'client-usage-summary',
  'usage-summary',
  'usage-charges',
] as const

export function invalidatePlaygroundQueries(queryClient: QueryClient) {
  for (const key of PLAYGROUND_INVALIDATION_KEYS) {
    void queryClient.invalidateQueries({ queryKey: [key] })
  }
}
