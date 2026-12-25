import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { opsApi } from '@/api'
import {
  atomsToDecimal,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { type SettlementCurrency } from '@gateway/kernel'
import { toast } from 'sonner'
import { type UpdatePlatformSettingsInput } from '@/api/ops'
import { describeError } from '@/lib/api-error'

export function readAtomsSetting(
  raw: unknown,
  currency: SettlementCurrency,
  registry: CurrencyRegistry,
  fallback = '0'
): string {
  if (typeof raw === 'string' && /^-?[0-9]+$/.test(raw)) {
    return atomsToDecimal(raw, currency, { registry })
  }
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    return atomsToDecimal(String(raw), currency, { registry })
  }
  return fallback
}

export function usePlatformSettingsQuery() {
  return useQuery({
    queryKey: ['admin-settings'],
    queryFn: () => opsApi.getSettings(),
  })
}

export function useSavePlatformSettings(options: {
  successMessage: string
  invalidateFx?: boolean
  onSuccess?: () => void
  onError?: (message: string) => void
}) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (buildPayload: () => UpdatePlatformSettingsInput) =>
      opsApi.updateSettings(buildPayload()),
    onSuccess: () => {
      toast.success(options.successMessage)
      void queryClient.invalidateQueries({ queryKey: ['admin-settings'] })
      if (options.invalidateFx) {
        void queryClient.invalidateQueries({ queryKey: ['admin-fx-rates'] })
      }
      options.onSuccess?.()
    },
    onError: (err) => {
      options.onError?.(describeError(err).message)
    },
  })
}
