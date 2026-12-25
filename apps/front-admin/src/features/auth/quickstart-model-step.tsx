import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { Switch } from '@gateway/console-ui/ui/switch'
import { Rocket } from 'lucide-react'

type QuickstartModelStepProps = {
  publicModelId: string
  upstreamModelId: string
  inputRateUsd: string
  outputRateUsd: string
  createDemoKey: boolean
  isPending: boolean
  bootstrapLocked: boolean
  onPublicModelIdChange: (value: string) => void
  onUpstreamModelIdChange: (value: string) => void
  onInputRateUsdChange: (value: string) => void
  onOutputRateUsdChange: (value: string) => void
  onCreateDemoKeyChange: (checked: boolean) => void
}

export function QuickstartModelStep({
  publicModelId,
  upstreamModelId,
  inputRateUsd,
  outputRateUsd,
  createDemoKey,
  isPending,
  bootstrapLocked,
  onPublicModelIdChange,
  onUpstreamModelIdChange,
  onInputRateUsdChange,
  onOutputRateUsdChange,
  onCreateDemoKeyChange,
}: QuickstartModelStepProps) {
  return (
    <section className='token-card flex flex-col gap-4 p-5'>
      <div className='flex items-center justify-between'>
        <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
          3. 首个模型与每百万 Token 定价（USD）
        </h2>
        <span className='text-[12px] text-[var(--text-muted)]'>
          精确有理数费率
        </span>
      </div>

      <div className='grid gap-3.5 sm:grid-cols-2'>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-public-model'>对外公开模型 ID</Label>
          <Input
            id='qs-public-model'
            required
            value={publicModelId}
            onChange={(event) => onPublicModelIdChange(event.target.value)}
            placeholder='gpt-4o-mini'
            className='font-mono-tabular'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-upstream-model'>上游实际模型 ID</Label>
          <Input
            id='qs-upstream-model'
            required
            value={upstreamModelId}
            onChange={(event) => onUpstreamModelIdChange(event.target.value)}
            placeholder='gpt-4o-mini'
            className='font-mono-tabular'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-input-rate'>输入单价（USD / 1M tokens）</Label>
          <Input
            id='qs-input-rate'
            value={inputRateUsd}
            onChange={(event) => onInputRateUsdChange(event.target.value)}
            placeholder='0.15'
            className='font-mono-tabular text-right'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='qs-output-rate'>输出单价（USD / 1M tokens）</Label>
          <Input
            id='qs-output-rate'
            value={outputRateUsd}
            onChange={(event) => onOutputRateUsdChange(event.target.value)}
            placeholder='0.60'
            className='font-mono-tabular text-right'
          />
        </div>
      </div>

      <div className='flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5'>
        <div className='flex items-center gap-2.5'>
          <Switch
            id='qs-demo-key'
            checked={createDemoKey}
            onCheckedChange={onCreateDemoKeyChange}
          />
          <Label htmlFor='qs-demo-key' className='text-[13px]'>
            自动签发首个可用 Gateway API Key
          </Label>
        </div>

        <Button type='submit' size='lg' disabled={isPending || bootstrapLocked}>
          <Rocket className='size-4' />
          {isPending ? '正在初始化…' : '一键部署并生成 API Key'}
        </Button>
      </div>
    </section>
  )
}
