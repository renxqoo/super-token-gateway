import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { catalogApi } from '@/api'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { type AdminModel, type ModelPricingRates } from '@/api/catalog'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { formatPerMillionRate } from '@/lib/money'
import { optionalRatePerMillionSchema } from '@/lib/validation'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'

function buildRates(fields: {
  input: string
  output: string
  cache_read?: string
  reasoning?: string
}): ModelPricingRates {
  const out: ModelPricingRates = {}
  for (const [key, raw] of Object.entries(fields)) {
    const trimmed = raw?.trim() ?? ''
    if (!trimmed) continue
    if (!optionalRatePerMillionSchema.safeParse(trimmed).success) {
      throw new Error(`费率 ${key} 格式无效：${trimmed}`)
    }
    out[key as keyof ModelPricingRates] = trimmed
  }
  return out
}

function CreatePricingDialog({
  open,
  onClose,
  models,
}: {
  open: boolean
  onClose: () => void
  models: readonly AdminModel[]
}) {
  const queryClient = useQueryClient()
  const [modelId, setModelId] = useState(models[0]?.id ?? '')
  const [supInput, setSupInput] = useState('0.15')
  const [supOutput, setSupOutput] = useState('0.60')
  const [supCacheRead, setSupCacheRead] = useState('')
  const [custInput, setCustInput] = useState('0.20')
  const [custOutput, setCustOutput] = useState('0.80')
  const [custCacheRead, setCustCacheRead] = useState('')
  const [ptsInput, setPtsInput] = useState('')
  const [ptsOutput, setPtsOutput] = useState('')
  const [error, setError] = useState<string | null>(null)

  const mutation = useMutation({
    mutationFn: () => {
      if (!modelId) throw new Error('请选择模型')
      const supplierRates = buildRates({
        input: supInput,
        output: supOutput,
        cache_read: supCacheRead,
      })
      const customerRates = buildRates({
        input: custInput,
        output: custOutput,
        cache_read: custCacheRead,
      })
      const pointsRates = buildRates({
        input: ptsInput,
        output: ptsOutput,
      })
      return catalogApi.createPricing({
        model_id: modelId,
        supplier_rates_usd: supplierRates,
        customer_rates_usd: customerRates,
        customer_rates_points:
          Object.keys(pointsRates).length > 0 ? pointsRates : null,
        source: 'MANUAL',
      })
    },
    onSuccess: () => {
      toast.success('新定价版本已创建并生效')
      void queryClient.invalidateQueries({ queryKey: ['admin-pricing'] })
      onClose()
    },
    onError: (err) => setError(describeError(err).message),
  })

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-xl'>
        <DialogHeader>
          <DialogTitle>新建定价版本</DialogTitle>
          <DialogDescription>
            所有费率单位为「每百万 Token」，支持精确小数或分数（如 1/3）。
          </DialogDescription>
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
            <Label htmlFor='pr-model'>目标模型</Label>
            <Select value={modelId} onValueChange={setModelId}>
              <SelectTrigger id='pr-model'>
                <SelectValue placeholder='选择模型' />
              </SelectTrigger>
              <SelectContent>
                {models.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.public_id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className='space-y-2 rounded-md border p-3'>
            <p className='text-xs font-semibold'>上游供应商成本（USD / 1M）</p>
            <div className='grid gap-3 sm:grid-cols-3'>
              <div className='grid gap-1'>
                <Label htmlFor='pr-sup-in'>输入</Label>
                <Input
                  id='pr-sup-in'
                  value={supInput}
                  onChange={(event) => setSupInput(event.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='pr-sup-out'>输出</Label>
                <Input
                  id='pr-sup-out'
                  value={supOutput}
                  onChange={(event) => setSupOutput(event.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='pr-sup-cache'>缓存命中（可选）</Label>
                <Input
                  id='pr-sup-cache'
                  value={supCacheRead}
                  onChange={(event) => setSupCacheRead(event.target.value)}
                />
              </div>
            </div>
          </div>
          <div className='space-y-2 rounded-md border p-3'>
            <p className='text-xs font-semibold'>客户 USD 定价（USD / 1M）</p>
            <div className='grid gap-3 sm:grid-cols-3'>
              <div className='grid gap-1'>
                <Label htmlFor='pr-cust-in'>输入</Label>
                <Input
                  id='pr-cust-in'
                  value={custInput}
                  onChange={(event) => setCustInput(event.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='pr-cust-out'>输出</Label>
                <Input
                  id='pr-cust-out'
                  value={custOutput}
                  onChange={(event) => setCustOutput(event.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='pr-cust-cache'>缓存命中（可选）</Label>
                <Input
                  id='pr-cust-cache'
                  value={custCacheRead}
                  onChange={(event) => setCustCacheRead(event.target.value)}
                />
              </div>
            </div>
          </div>
          <div className='space-y-2 rounded-md border p-3'>
            <p className='text-xs font-semibold'>
              客户 POINTS 定价覆盖（pts / 1M，留空按全局换算比例折算）
            </p>
            <div className='grid gap-3 sm:grid-cols-2'>
              <div className='grid gap-1'>
                <Label htmlFor='pr-pts-in'>输入（pts / 1M）</Label>
                <Input
                  id='pr-pts-in'
                  value={ptsInput}
                  onChange={(event) => setPtsInput(event.target.value)}
                  placeholder='可选'
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='pr-pts-out'>输出（pts / 1M）</Label>
                <Input
                  id='pr-pts-out'
                  value={ptsOutput}
                  onChange={(event) => setPtsOutput(event.target.value)}
                  placeholder='可选'
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' onClick={onClose}>
              取消
            </Button>
            <Button type='submit' disabled={mutation.isPending}>
              {mutation.isPending ? '保存中…' : '发布定价版本'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function PricingCatalogPanel() {
  const [modelFilter, setModelFilter] = useState('all')
  const [createOpen, setCreateOpen] = useState(false)

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const pricingQuery = useQuery({
    queryKey: ['admin-pricing', modelFilter],
    queryFn: () =>
      catalogApi.listPricing(
        modelFilter !== 'all' ? { model_id: modelFilter } : undefined
      ),
  })

  const models = useMemo(
    () => modelsQuery.data?.items ?? [],
    [modelsQuery.data?.items]
  )
  const modelMap = useMemo(
    () => new Map(models.map((item) => [item.id, item])),
    [models]
  )

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <Select value={modelFilter} onValueChange={setModelFilter}>
          <SelectTrigger className='w-64'>
            <SelectValue placeholder='按模型筛选' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='all'>全部模型</SelectItem>
            {models.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.public_id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          disabled={models.length === 0}
          onClick={() => setCreateOpen(true)}
        >
          <Plus className='size-4' /> 新建定价版本
        </Button>
      </div>

      <QueryContent query={pricingQuery}>
        {({ items }) =>
          items.length === 0 ? (
            <div className='rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground'>
              暂无定价版本记录。
            </div>
          ) : (
            <div className='overflow-x-auto rounded-md border'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>模型 / 版本</TableHead>
                    <TableHead>来源</TableHead>
                    <TableHead>上游成本（USD / 1M）</TableHead>
                    <TableHead>客户 USD 价（/ 1M）</TableHead>
                    <TableHead>客户积分覆写</TableHead>
                    <TableHead>生效时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((entry) => {
                    const model = modelMap.get(entry.model_id)
                    return (
                      <TableRow key={entry.id}>
                        <TableCell>
                          <div className='font-mono text-xs font-medium'>
                            {model?.public_id ?? entry.model_id}
                          </div>
                          <Badge
                            variant='outline'
                            className='mt-1 font-mono text-[10px]'
                          >
                            v{entry.version}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            domain='pricingSource'
                            value={entry.source}
                          />
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          入{' '}
                          {formatPerMillionRate(
                            entry.supplier_rates_usd.input,
                            'USD'
                          )}
                          <br />出{' '}
                          {formatPerMillionRate(
                            entry.supplier_rates_usd.output,
                            'USD'
                          )}
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          入{' '}
                          {formatPerMillionRate(
                            entry.customer_rates_usd.input,
                            'USD'
                          )}
                          <br />出{' '}
                          {formatPerMillionRate(
                            entry.customer_rates_usd.output,
                            'USD'
                          )}
                        </TableCell>
                        <TableCell className='font-mono text-xs'>
                          {entry.customer_rates_points ? (
                            <>
                              入{' '}
                              {formatPerMillionRate(
                                entry.customer_rates_points.input,
                                'POINTS'
                              )}
                              <br />出{' '}
                              {formatPerMillionRate(
                                entry.customer_rates_points.output,
                                'POINTS'
                              )}
                            </>
                          ) : (
                            <span className='text-muted-foreground'>
                              按锚定比例自动折算
                            </span>
                          )}
                        </TableCell>
                        <TableCell className='text-xs text-muted-foreground'>
                          {formatDateTime(entry.effective_from)}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )
        }
      </QueryContent>

      {createOpen && (
        <CreatePricingDialog
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          models={models}
        />
      )}
    </div>
  )
}
