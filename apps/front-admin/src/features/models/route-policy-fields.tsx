import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import { Switch } from '@gateway/console-ui/ui/switch'
import { type RoutePolicyFormState } from './route-policy-helpers'

export function RoutePolicyFields({
  value,
  onChange,
}: {
  value: RoutePolicyFormState
  onChange: (next: RoutePolicyFormState) => void
}) {
  return (
    <div className='token-well space-y-3 p-4'>
      <div className='text-[12.5px] font-semibold text-[var(--text-primary)]'>
        请求转换与重试策略（request_policy / retry_policy）
      </div>
      <div className='grid gap-3 sm:grid-cols-2'>
        <div className='grid gap-1.5'>
          <Label htmlFor='rt-conv-mode' className='text-[12px]'>
            跨协议转换模式
          </Label>
          <Select
            value={value.conversionMode}
            onValueChange={(next) =>
              onChange({
                ...value,
                conversionMode: next as RoutePolicyFormState['conversionMode'],
              })
            }
          >
            <SelectTrigger
              id='rt-conv-mode'
              className='h-9 w-full bg-[var(--bg-surface)]'
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='default'>跟随网关默认（compat）</SelectItem>
              <SelectItem value='compat'>兼容模式（compat）</SelectItem>
              <SelectItem value='strict'>严格无损（strict）</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='rt-max-attempts' className='text-[12px]'>
            最大尝试次数（1–10）
          </Label>
          <Input
            id='rt-max-attempts'
            type='number'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)]'
            value={value.maxAttempts}
            onChange={(event) =>
              onChange({ ...value, maxAttempts: event.target.value })
            }
            placeholder='留空走默认'
          />
        </div>
      </div>
      <div className='grid gap-3 sm:grid-cols-2'>
        <div className='grid gap-1.5'>
          <Label htmlFor='rt-blocked-params' className='text-[12px]'>
            屏蔽参数（逗号分隔）
          </Label>
          <Input
            id='rt-blocked-params'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)] text-[12.5px]'
            value={value.blockedParameters}
            onChange={(event) =>
              onChange({ ...value, blockedParameters: event.target.value })
            }
            placeholder='seed, logprobs'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='rt-allowed-params' className='text-[12px]'>
            允许参数白名单（可选）
          </Label>
          <Input
            id='rt-allowed-params'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)] text-[12.5px]'
            value={value.allowedParameters}
            onChange={(event) =>
              onChange({ ...value, allowedParameters: event.target.value })
            }
            placeholder='留空表示不限'
          />
        </div>
      </div>
      <div className='grid gap-3 sm:grid-cols-3'>
        <div className='grid gap-1.5'>
          <Label htmlFor='rt-conn-ms' className='text-[12px]'>
            连接超时 (ms)
          </Label>
          <Input
            id='rt-conn-ms'
            type='number'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)]'
            value={value.connectTimeoutMs}
            onChange={(event) =>
              onChange({ ...value, connectTimeoutMs: event.target.value })
            }
            placeholder='5000'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='rt-fc-ms' className='text-[12px]'>
            首字超时 (ms)
          </Label>
          <Input
            id='rt-fc-ms'
            type='number'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)]'
            value={value.firstContentTimeoutMs}
            onChange={(event) =>
              onChange({ ...value, firstContentTimeoutMs: event.target.value })
            }
            placeholder='60000'
          />
        </div>
        <div className='grid gap-1.5'>
          <Label htmlFor='rt-idle-ms' className='text-[12px]'>
            流式空闲超时 (ms)
          </Label>
          <Input
            id='rt-idle-ms'
            type='number'
            className='font-mono-tabular h-9 bg-[var(--bg-surface)]'
            value={value.streamIdleTimeoutMs}
            onChange={(event) =>
              onChange({ ...value, streamIdleTimeoutMs: event.target.value })
            }
            placeholder='60000'
          />
        </div>
      </div>
      <div className='flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5'>
        <div>
          <Label htmlFor='rt-ambiguous' className='cursor-pointer text-[12px]'>
            允许模糊失败重试（retry_on_ambiguous）
          </Label>
          <p className='mt-0.5 text-[11px] text-[var(--text-muted)]'>
            开启后上游连接中途断开且无响应头时允许自动切路由重试
          </p>
        </div>
        <Switch
          id='rt-ambiguous'
          checked={value.retryOnAmbiguous}
          onCheckedChange={(checked) =>
            onChange({ ...value, retryOnAmbiguous: checked })
          }
        />
      </div>
    </div>
  )
}
