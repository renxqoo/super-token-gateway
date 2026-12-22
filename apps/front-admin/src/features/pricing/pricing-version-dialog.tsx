import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type Dimension } from '@gateway/ai/values'
import { type PricingSide } from '@gateway/kernel'
import { pricingApi } from '@/api'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminModel } from '@/api/catalog'
import {
  type PriceVersionView,
  type PricingOperation,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import {
  currencySymbolFor,
  formatCurrencyAtoms,
  formatCurrencyOptionLabel,
} from '@/lib/money'
import {
  atomRationalToDisplayRate,
  isPerMillionDimension,
  OPERATION_OPTIONS,
  operationModality,
  parseNegativeMarginDetails,
  type NegativeMarginDetails,
} from '@/lib/pricing'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  PricingVersionImageFields,
  PricingVersionMediaFields,
  type ImageMatrixRow,
  type MediaMatrixRow,
} from './pricing-version-media-fields'
import {
  buildPriceVersionPayload,
  createInitialCliffRows,
  createInitialImageMatrix,
  createInitialMediaMatrix,
  createInitialTextFields,
  defaultMediaDimensionForOperation,
  nextPriceRowId,
  WILDCARD_MODEL,
} from './pricing-version-payload'
import {
  PricingVersionTextFields,
  type CliffRow,
} from './pricing-version-text-fields'

export function PricingVersionDialog({
  open,
  onClose,
  models,
  initialVersion,
}: {
  open: boolean
  onClose: () => void
  models: readonly AdminModel[]
  initialVersion?: PriceVersionView | null
}) {
  const queryClient = useQueryClient()
  const { currencies, registry } = useCurrencies()

  const initCurrency = initialVersion?.currency ?? 'CNY'
  const initOp: PricingOperation = initialVersion?.operation ?? 'chat'
  const initSide: PricingSide = initialVersion?.side ?? 'CUSTOMER'

  const [modelId, setModelId] = useState<string>(
    initialVersion
      ? (initialVersion.model_id ?? WILDCARD_MODEL)
      : (models[0]?.id ?? WILDCARD_MODEL)
  )
  const [operation, setOperation] = useState<PricingOperation>(initOp)
  const [side, setSide] = useState<PricingSide>(initSide)
  const [currency, setCurrency] = useState<string>(
    currencies.some((c) => c.code === initCurrency)
      ? initCurrency
      : (currencies[0]?.code ?? 'USD')
  )
  const [effectiveFrom, setEffectiveFrom] = useState('')
  const [textFields, setTextFields] = useState(() =>
    createInitialTextFields(initialVersion, initCurrency, registry)
  )
  const [advancedOpen, setAdvancedOpen] = useState(() =>
    Boolean(
      initialVersion?.rates.cache_write_5m_tokens ||
        initialVersion?.rates.cache_write_1h_tokens ||
        initialVersion?.pricing_spec.reasoning_rate ||
        initialVersion?.pricing_spec.cliff ||
        initialVersion?.pricing_spec.min_charge_atoms ||
        initialVersion?.pricing_spec.max_charge_atoms
    )
  )
  const [cliffEnabled, setCliffEnabled] = useState(() =>
    Boolean(initialVersion?.pricing_spec.cliff)
  )
  const [cliffRows, setCliffRows] = useState<CliffRow[]>(() =>
    createInitialCliffRows(initialVersion, initCurrency, registry)
  )

  const [imageBillingMode, setImageBillingMode] = useState<
    'per_image' | 'image_tokens'
  >(() =>
    initialVersion &&
    (initialVersion.rates.image_output_tokens ||
      initialVersion.rates.image_input_tokens)
      ? 'image_tokens'
      : 'per_image'
  )
  const [imageBaseRate, setImageBaseRate] = useState(() =>
    atomRationalToDisplayRate(
      initialVersion?.rates.images,
      initCurrency,
      false,
      registry
    )
  )
  const [imageInputTokenRate, setImageInputTokenRate] = useState(() =>
    atomRationalToDisplayRate(
      initialVersion?.rates.image_input_tokens,
      initCurrency,
      true,
      registry
    )
  )
  const [imageOutputTokenRate, setImageOutputTokenRate] = useState(() =>
    atomRationalToDisplayRate(
      initialVersion?.rates.image_output_tokens,
      initCurrency,
      true,
      registry
    )
  )
  const [imageMatrix, setImageMatrix] = useState<ImageMatrixRow[]>(() =>
    createInitialImageMatrix(initialVersion, initCurrency, registry)
  )

  const [mediaDim, setMediaDim] = useState<Dimension>(() => {
    if (initialVersion) {
      for (const dim of Object.keys(initialVersion.rates) as Dimension[]) {
        if (
          dim === 'video_seconds' ||
          dim === 'video_ms' ||
          dim === 'audio_seconds' ||
          dim === 'audio_ms' ||
          dim === 'music_ms' ||
          dim === 'characters'
        ) {
          return dim
        }
      }
    }
    return defaultMediaDimensionForOperation(initOp)
  })
  const [mediaBaseRate, setMediaBaseRate] = useState(() => {
    const dim = defaultMediaDimensionForOperation(initOp)
    return atomRationalToDisplayRate(
      initialVersion?.rates[dim],
      initCurrency,
      isPerMillionDimension(dim),
      registry
    )
  })
  const [quantizerMinUnits, setQuantizerMinUnits] = useState(
    () => initialVersion?.pricing_spec.quantizers?.[mediaDim]?.min_units ?? ''
  )
  const [quantizerStep, setQuantizerStep] = useState(
    () => initialVersion?.pricing_spec.quantizers?.[mediaDim]?.step ?? ''
  )
  const [mediaMatrix, setMediaMatrix] = useState<MediaMatrixRow[]>(() =>
    createInitialMediaMatrix(initialVersion, initCurrency, mediaDim, registry)
  )

  const [error, setError] = useState<string | null>(null)
  const [negativeMargin, setNegativeMargin] =
    useState<NegativeMarginDetails | null>(null)
  const [confirmNegativeMargin, setConfirmNegativeMargin] = useState(false)

  const modality = operationModality(operation)
  const symbol = currencySymbolFor(currency, registry)
  const availableCurrencies = useMemo(
    () =>
      side === 'SUPPLIER'
        ? currencies.filter((item) => item.code !== 'POINTS')
        : currencies,
    [currencies, side]
  )

  function clearMarginWarning() {
    if (negativeMargin) {
      setNegativeMargin(null)
      setConfirmNegativeMargin(false)
    }
  }

  const mutation = useMutation({
    mutationFn: (allowNegativeMargin: boolean) =>
      pricingApi.createPriceVersion(
        buildPriceVersionPayload(
          {
            modelId,
            operation,
            side,
            currency,
            effectiveFrom,
            textFields,
            cliffEnabled,
            cliffRows,
            imageBillingMode,
            imageBaseRate,
            imageInputTokenRate,
            imageOutputTokenRate,
            imageMatrix,
            mediaDim,
            mediaBaseRate,
            quantizerMinUnits,
            quantizerStep,
            mediaMatrix,
          },
          registry,
          allowNegativeMargin
        )
      ),
    onSuccess: () => {
      toast.success('新价目版本已发布并刷新网关配置纪元')
      void queryClient.invalidateQueries({ queryKey: ['admin-pricing-versions'] })
      onClose()
    },
    onError: (err) => {
      const info = describeError(err)
      if (info.status === 422 && info.code === 'negative_margin_detected') {
        setNegativeMargin(parseNegativeMarginDetails(info.details))
        setConfirmNegativeMargin(false)
        setError(info.message)
        return
      }
      setError(info.message)
    },
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[92vh] overflow-y-auto sm:max-w-3xl'>
        <DialogHeader>
          <DialogTitle>
            {initialVersion ? '基于现有版本新建价卡' : '新建标准价目版本'}
          </DialogTitle>
          <DialogDescription>
            按模型与操作模态自适应录入单价、属性矩阵、阶梯价与量化规则，支持小数或分数（如 1/3）。
          </DialogDescription>
        </DialogHeader>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate(Boolean(negativeMargin && confirmNegativeMargin))
          }}
          className='space-y-4'
        >
          {negativeMargin && (
            <Alert variant='destructive'>
              <AlertTriangle className='size-4' />
              <AlertTitle>
                检测到负毛利定价（422 negative_margin_detected）
              </AlertTitle>
              <AlertDescription className='mt-2 space-y-2 text-xs'>
                <div className='grid gap-1 sm:grid-cols-3'>
                  <div>
                    客户试算费用：
                    <span className='font-mono font-semibold'>
                      {formatCurrencyAtoms(
                        negativeMargin.customer_atoms,
                        negativeMargin.customer_currency,
                        { registry }
                      )}
                    </span>
                  </div>
                  <div>
                    上游成本：
                    <span className='font-mono font-semibold'>
                      {formatCurrencyAtoms(
                        negativeMargin.supplier_atoms,
                        negativeMargin.supplier_currency,
                        { registry }
                      )}
                    </span>
                    {negativeMargin.normalized_supplier_atoms &&
                      negativeMargin.supplier_currency !==
                        negativeMargin.customer_currency && (
                        <span>
                          {' '}
                          (≈{' '}
                          {formatCurrencyAtoms(
                            negativeMargin.normalized_supplier_atoms,
                            negativeMargin.customer_currency,
                            { registry }
                          )}
                          )
                        </span>
                      )}
                  </div>
                  <div>
                    预计毛利：
                    <span className='font-mono font-semibold'>
                      {negativeMargin.gross_margin_atoms
                        ? formatCurrencyAtoms(
                            negativeMargin.gross_margin_atoms,
                            negativeMargin.customer_currency,
                            { showSign: true, registry }
                          )
                        : '—'}
                      {negativeMargin.margin_bps
                        ? ` (${(Number(negativeMargin.margin_bps) / 100).toFixed(2)}%)`
                        : ''}
                    </span>
                  </div>
                </div>
                <div className='flex items-center gap-2 pt-1'>
                  <Checkbox
                    id='pv-confirm-neg-margin'
                    checked={confirmNegativeMargin}
                    onCheckedChange={(checked) =>
                      setConfirmNegativeMargin(checked === true)
                    }
                  />
                  <Label
                    htmlFor='pv-confirm-neg-margin'
                    className='cursor-pointer text-xs font-medium'
                  >
                    我已知晓该定价低于上游成本（负毛利），仍需强制发布
                  </Label>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {error && !negativeMargin && (
            <Alert variant='destructive'>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pv-model'>目标模型</Label>
              <Select
                value={modelId}
                onValueChange={(value) => {
                  setModelId(value)
                  clearMarginWarning()
                }}
              >
                <SelectTrigger id='pv-model'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={WILDCARD_MODEL}>全部模型 (*)</SelectItem>
                  {models.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.public_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pv-operation'>适用操作</Label>
              <Select
                value={operation}
                onValueChange={(value) => {
                  const nextOp = value as PricingOperation
                  setOperation(nextOp)
                  setMediaDim(defaultMediaDimensionForOperation(nextOp))
                  clearMarginWarning()
                }}
              >
                <SelectTrigger id='pv-operation'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OPERATION_OPTIONS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pv-side'>定价侧别</Label>
              <Select
                value={side}
                onValueChange={(value) => {
                  const nextSide = value as PricingSide
                  setSide(nextSide)
                  if (nextSide === 'SUPPLIER' && currency === 'POINTS') {
                    const fallback =
                      currencies.find((c) => c.code === 'USD')?.code ??
                      currencies.find((c) => c.code !== 'POINTS')?.code ??
                      'USD'
                    setCurrency(fallback)
                  }
                  clearMarginWarning()
                }}
              >
                <SelectTrigger id='pv-side'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='CUSTOMER'>客户售价 (CUSTOMER)</SelectItem>
                  <SelectItem value='SUPPLIER'>供应商成本 (SUPPLIER)</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pv-currency'>计价币种</Label>
              <Select
                value={currency}
                onValueChange={(value) => {
                  setCurrency(value)
                  clearMarginWarning()
                }}
              >
                <SelectTrigger id='pv-currency'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {availableCurrencies.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {formatCurrencyOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {modality === 'text' && (
            <PricingVersionTextFields
              operation={operation}
              currency={currency}
              symbol={symbol}
              {...textFields}
              advancedOpen={advancedOpen}
              cliffEnabled={cliffEnabled}
              cliffRows={cliffRows}
              onChangeField={(field, value) => {
                setTextFields((prev) => ({ ...prev, [field]: value }))
                clearMarginWarning()
              }}
              onAdvancedOpenChange={setAdvancedOpen}
              onCliffEnabledChange={(checked) => {
                setCliffEnabled(checked)
                clearMarginWarning()
              }}
              onUpdateCliffRow={(id, patch) => {
                setCliffRows((prev) =>
                  prev.map((item) =>
                    item.id === id ? { ...item, ...patch } : item
                  )
                )
                clearMarginWarning()
              }}
              onAddCliffRow={() =>
                setCliffRows((prev) => [
                  ...prev,
                  {
                    id: nextPriceRowId('cliff'),
                    minDriver: '200000',
                    input: '',
                    output: '',
                    cacheRead: '',
                    reasoning: '',
                  },
                ])
              }
              onRemoveCliffRow={(id) =>
                setCliffRows((prev) => prev.filter((item) => item.id !== id))
              }
            />
          )}

          {modality === 'image' && (
            <PricingVersionImageFields
              symbol={symbol}
              imageBillingMode={imageBillingMode}
              imageBaseRate={imageBaseRate}
              imageInputTokenRate={imageInputTokenRate}
              imageOutputTokenRate={imageOutputTokenRate}
              imageMatrix={imageMatrix}
              onBillingModeChange={setImageBillingMode}
              onBaseRateChange={(val) => {
                setImageBaseRate(val)
                clearMarginWarning()
              }}
              onInputTokenRateChange={(val) => {
                setImageInputTokenRate(val)
                clearMarginWarning()
              }}
              onOutputTokenRateChange={(val) => {
                setImageOutputTokenRate(val)
                clearMarginWarning()
              }}
              onAddRow={() =>
                setImageMatrix((prev) => [
                  ...prev,
                  {
                    id: nextPriceRowId('img'),
                    size: '1024x1024',
                    imageSizeTier: '',
                    quality: 'high',
                    background: '',
                    rate: '',
                  },
                ])
              }
              onUpdateRow={(id, patch) =>
                setImageMatrix((prev) =>
                  prev.map((item) =>
                    item.id === id ? { ...item, ...patch } : item
                  )
                )
              }
              onRemoveRow={(id) =>
                setImageMatrix((prev) => prev.filter((item) => item.id !== id))
              }
            />
          )}

          {(modality === 'video' || modality === 'audio') && (
            <PricingVersionMediaFields
              operation={operation}
              symbol={symbol}
              mediaDim={mediaDim}
              mediaBaseRate={mediaBaseRate}
              quantizerMinUnits={quantizerMinUnits}
              quantizerStep={quantizerStep}
              mediaMatrix={mediaMatrix}
              onMediaDimChange={setMediaDim}
              onMediaBaseRateChange={(val) => {
                setMediaBaseRate(val)
                clearMarginWarning()
              }}
              onQuantizerMinChange={setQuantizerMinUnits}
              onQuantizerStepChange={setQuantizerStep}
              onAddRow={() =>
                setMediaMatrix((prev) => [
                  ...prev,
                  {
                    id: nextPriceRowId('med'),
                    resolution: modality === 'video' ? '1080p' : '',
                    hasAudio: modality === 'video' ? 'true' : 'any',
                    aspectRatio: '',
                    voice: '',
                    rate: '',
                  },
                ])
              }
              onUpdateRow={(id, patch) =>
                setMediaMatrix((prev) =>
                  prev.map((item) =>
                    item.id === id ? { ...item, ...patch } : item
                  )
                )
              }
              onRemoveRow={(id) =>
                setMediaMatrix((prev) => prev.filter((item) => item.id !== id))
              }
            />
          )}

          <div className='grid gap-1.5 sm:w-1/2'>
            <Label htmlFor='pv-eff-from'>生效时间（可选，留空立即生效）</Label>
            <Input
              id='pv-eff-from'
              type='datetime-local'
              value={effectiveFrom}
              onChange={(e) => setEffectiveFrom(e.target.value)}
            />
          </div>

          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button
              type='submit'
              variant={negativeMargin ? 'destructive' : 'default'}
              disabled={
                mutation.isPending ||
                (Boolean(negativeMargin) && !confirmNegativeMargin)
              }
            >
              {mutation.isPending
                ? '保存中…'
                : negativeMargin
                  ? '确认负毛利并强制发布'
                  : '发布价目版本'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
