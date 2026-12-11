import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { type JsonObject } from '@/api/shared'
import {
  upstreamApi,
  type AccountingConnection,
  type Channel,
} from '@/api/upstream'
import { parseJsonObject, prettyJson } from '@/lib/json'
import { useApiMutation } from '@/hooks/use-api-mutation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ErrorAlert } from '@/components/display/error-alert'

type Mode = 'balance' | 'webhook' | 'poll'
type Settings = Partial<Record<Mode, JsonObject>> & { import_currency?: string }

const modes: { name: Mode; label: string }[] = [
  { name: 'balance', label: '余额或额度' },
  { name: 'webhook', label: 'Webhook' },
  { name: 'poll', label: '定时查单' },
]

const templates: Settings[] = [
  { balance: { path: '/quota', amount_path: 'balance', unit: 'credits' } },
  { webhook: { currency: 'USD', credential: '', delivery: 'final_receipt' } },
  { poll: { currency: 'USD', credential: '', endpoint: '' } },
  {
    poll: {
      currency: 'USD',
      credential: '',
      endpoint: '',
      page: { items_path: 'items', next_cursor_path: 'next_cursor' },
    },
  },
  { import_currency: 'USD' },
]

const templateNames = [
  '余额查询',
  '签名逐笔回执',
  '按请求单号查账',
  '按游标补拉账单',
  'CSV 账单导入',
]

function fieldValue(value: unknown) {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : ''
}

function objectValue(value: unknown): JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {}
}

export function AccountingConnectionForm({
  accountId,
  channels,
  existing,
  onClose,
}: {
  accountId: string
  channels: Channel[]
  existing?: AccountingConnection
  onClose: () => void
}) {
  const [id, setId] = useState(existing?.id ?? '')
  const [channelId, selectChannel] = useState(
    existing?.channel_id ?? (channels.length === 1 ? channels[0]?.id : '') ?? ''
  )
  const [active, setActive] = useState(existing?.active ?? true)
  const [settings, setSettings] = useState<Settings>(() => ({
    ...(existing?.balance && { balance: existing.balance }),
    ...(existing?.webhook && { webhook: existing.webhook }),
    ...(existing?.poll && { poll: existing.poll }),
    ...(existing?.import_currency && {
      import_currency: existing.import_currency,
    }),
  }))
  const [testRequest, setTestRequest] = useState('')
  const [sample, setSample] = useState('')
  const [timestamp, setTimestamp] = useState('')
  const [signature, setSignature] = useState('')
  const configuration = {
    ...settings,
    account_id: accountId,
    channel_id: channelId,
    active,
    expected_revision: existing?.revision ?? 0,
  }
  const valid =
    /^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) &&
    !!channelId &&
    Object.values(settings).some(Boolean)
  const publish = useApiMutation({
    mutationFn: () =>
      upstreamApi.publishAccountingConnection(accountId, id, configuration),
    refresh: ['upstream-account-accounting', 'upstream-accounts'],
    successText: '账务连接已发布',
    inlineError: true,
    onDone: onClose,
  })
  const preview = useMutation({
    mutationFn: () =>
      upstreamApi.testAccountingConnection(accountId, id, {
        configuration,
        ...(testRequest.trim() && { test_request_id: testRequest.trim() }),
        ...(sample.trim() && {
          sample: {
            body: sample,
            ...(timestamp.trim() && { timestamp: timestamp.trim() }),
            ...(signature.trim() && { signature: signature.trim() }),
          },
        }),
      }),
  })
  function update(next: Settings) {
    setSettings(next)
    preview.reset()
  }
  return (
    <form
      className='space-y-3 rounded-md border p-3'
      onSubmit={(e) => {
        e.preventDefault()
        if (valid) publish.mutate()
      }}
    >
      <div className='grid gap-3 sm:grid-cols-2'>
        <Label className='grid gap-2'>
          连接标识
          <Input
            value={id}
            disabled={!!existing}
            onChange={(e) => {
              setId(e.target.value)
              preview.reset()
            }}
          />
        </Label>
        <div className='grid gap-2'>
          <Label htmlFor='accounting-channel'>绑定渠道</Label>
          <Select
            value={channelId}
            onValueChange={(value) => {
              selectChannel(value)
              preview.reset()
            }}
            disabled={!!existing}
          >
            <SelectTrigger id='accounting-channel'>
              <SelectValue placeholder='选择渠道' />
            </SelectTrigger>
            <SelectContent>
              {existing &&
                !channels.some((channel) => channel.id === channelId) && (
                  <SelectItem value={channelId}>
                    已移出的渠道 · {channelId}
                  </SelectItem>
                )}
              {channels.map((channel) => (
                <SelectItem key={channel.id} value={channel.id}>
                  {channel.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {!existing && (
        <div className='grid gap-2'>
          <Label htmlFor='accounting-template'>配置模板</Label>
          <Select
            onValueChange={(index) =>
              update({ ...settings, ...templates[Number(index)] })
            }
          >
            <SelectTrigger id='accounting-template'>
              <SelectValue placeholder='选择取数方式' />
            </SelectTrigger>
            <SelectContent>
              {templateNames.map((label, i) => (
                <SelectItem key={label} value={String(i)}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {modes.map(({ name, label }) => (
        <fieldset className='space-y-2 rounded-md border p-2' key={name}>
          <legend className='px-1 text-sm font-medium'>{label}</legend>
          <Label className='flex items-center gap-2'>
            <Switch
              checked={!!settings[name]}
              onCheckedChange={(enabled) =>
                update({
                  ...settings,
                  [name]: enabled
                    ? (templates[
                        name === 'balance' ? 0 : name === 'webhook' ? 1 : 2
                      ]?.[name] ?? {})
                    : undefined,
                })
              }
            />{' '}
            配置{label}
          </Label>
          {settings[name] && (
            <ModeFields
              key={name}
              mode={name}
              value={settings[name]}
              onChange={(value) => update({ ...settings, [name]: value })}
            />
          )}
        </fieldset>
      ))}
      <Label className='flex items-center gap-2'>
        <Switch
          checked={settings.import_currency !== undefined}
          onCheckedChange={(enabled) =>
            update({
              ...settings,
              import_currency: enabled ? 'USD' : undefined,
            })
          }
        />
        启用 CSV 账单导入
      </Label>
      {settings.import_currency !== undefined && (
        <Label className='grid gap-2'>
          导入币种
          <Input
            value={settings.import_currency}
            onChange={(e) =>
              update({
                ...settings,
                import_currency: e.target.value.toUpperCase(),
              })
            }
          />
        </Label>
      )}
      <Label className='flex items-center gap-2'>
        <Switch checked={active} onCheckedChange={setActive} />
        发布后启用
      </Label>
      {(settings.balance || settings.webhook || settings.poll) && (
        <details className='rounded-md border p-2'>
          <summary className='cursor-pointer text-sm font-medium'>
            发布前检查
          </summary>
          <div className='mt-2 space-y-2'>
            {settings.poll && !settings.poll.page && (
              <Label className='grid gap-2'>
                试查单号
                <Input
                  value={testRequest}
                  onChange={(e) => {
                    setTestRequest(e.target.value)
                    preview.reset()
                  }}
                />
              </Label>
            )}
            {settings.webhook && (
              <>
                <Label className='grid gap-2'>
                  Webhook 样例正文
                  <Textarea
                    value={sample}
                    onChange={(e) => {
                      setSample(e.target.value)
                      preview.reset()
                    }}
                  />
                </Label>
                <div className='grid gap-2 sm:grid-cols-2'>
                  <Label className='grid gap-2'>
                    样例时间戳
                    <Input
                      value={timestamp}
                      onChange={(e) => {
                        setTimestamp(e.target.value)
                        preview.reset()
                      }}
                    />
                  </Label>
                  <Label className='grid gap-2'>
                    样例签名
                    <Input
                      value={signature}
                      onChange={(e) => {
                        setSignature(e.target.value)
                        preview.reset()
                      }}
                    />
                  </Label>
                </div>
              </>
            )}
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={!valid || preview.isPending}
              onClick={() => preview.mutate()}
            >
              {preview.isPending ? '检查中…' : '执行只读检查'}
            </Button>
            {preview.isError && <ErrorAlert error={preview.error} />}
            {preview.data && <AccountingTestResult data={preview.data.data} />}
          </div>
        </details>
      )}
      {publish.isError && <ErrorAlert error={publish.error} write />}
      <div className='flex gap-2'>
        <Button type='button' size='sm' variant='ghost' onClick={onClose}>
          取消
        </Button>
        <Button size='sm' type='submit' disabled={!valid || publish.isPending}>
          发布连接
        </Button>
      </div>
    </form>
  )
}

function ModeFields({
  mode,
  value,
  onChange,
}: {
  mode: Mode
  value: JsonObject
  onChange: (value: JsonObject) => void
}) {
  const [advanced, setAdvanced] = useState<string | null>(null)
  const change = (key: string, next: unknown) =>
    onChange({ ...value, [key]: next })
  const text = (key: string, label: string) => (
    <Label className='grid gap-2' key={key}>
      {label}
      <Input
        value={fieldValue(value[key])}
        onChange={(e) => change(key, e.target.value)}
      />
    </Label>
  )
  const receipt = objectValue(value.receipt)
  const page = objectValue(value.page)
  return (
    <div className='space-y-2'>
      <div className='grid gap-2 sm:grid-cols-2'>
        {mode === 'balance' ? (
          <>
            {text('path', '查询路径')}
            {text('amount_path', '额度字段')}
            {text('unit', '原始单位')}
          </>
        ) : (
          <>
            {text('currency', '结算币种')}
            {text('credential', '部署凭据标识')}
            {mode === 'poll' && text('endpoint', '只读查询地址')}
            {mode === 'webhook' && (
              <Label className='grid gap-2'>
                回执方式
                <select
                  className='rounded-md border p-1'
                  value={fieldValue(value.delivery) || 'final_receipt'}
                  onChange={(e) => change('delivery', e.target.value)}
                >
                  <option value='final_receipt'>直收费用回执</option>
                  <option value='notification'>通知后查单</option>
                </select>
              </Label>
            )}
          </>
        )}
      </div>
      {mode === 'poll' && (
        <>
          <Label className='flex items-center gap-2'>
            <Switch
              checked={!!value.page}
              onCheckedChange={(enabled) =>
                change(
                  'page',
                  enabled
                    ? { items_path: 'items', next_cursor_path: 'next_cursor' }
                    : undefined
                )
              }
            />
            按游标补拉
          </Label>
          {value.page ? (
            <div className='grid gap-2 sm:grid-cols-2'>
              {(
                [
                  ['items_path', '记录列表字段'],
                  ['next_cursor_path', '下一游标字段'],
                  ['cursor_parameter', '游标参数'],
                ] as const
              ).map(([key, title]) => (
                <Label className='grid gap-2' key={key}>
                  {title}
                  <Input
                    value={fieldValue(page[key])}
                    onChange={(e) =>
                      change('page', {
                        ...page,
                        [key]: e.target.value || undefined,
                      })
                    }
                  />
                </Label>
              ))}
            </div>
          ) : (
            text('request_id_parameter', '查单参数')
          )}
        </>
      )}
      {mode !== 'balance' && (
        <details className='space-y-2'>
          <summary className='cursor-pointer text-sm'>回执字段映射</summary>
          <div className='grid gap-2 sm:grid-cols-2'>
            {(
              [
                ['request_id_path', '上游请求 ID'],
                ['evidence_path', '凭证号'],
                ['status_path', '完成状态字段'],
                ['cost_path', '费用'],
              ] as const
            ).map(([key, title]) => (
              <Label className='grid gap-2' key={key}>
                {title}
                <Input
                  value={fieldValue(receipt[key])}
                  onChange={(e) =>
                    change('receipt', {
                      ...receipt,
                      [key]: e.target.value || undefined,
                    })
                  }
                />
              </Label>
            ))}
            <Label className='grid gap-2'>
              完成状态值
              <Input
                value={
                  receipt.final_value === undefined
                    ? ''
                    : String(receipt.final_value)
                }
                onChange={(e) =>
                  change('receipt', {
                    ...receipt,
                    final_value: e.target.value || undefined,
                  })
                }
              />
            </Label>
            <Label className='grid gap-2'>
              币种来源
              <select
                className='rounded-md border p-1'
                value={fieldValue(receipt.currency_source) || 'field'}
                onChange={(e) =>
                  change('receipt', {
                    ...receipt,
                    currency_source: e.target.value,
                  })
                }
              >
                <option value='field'>读取回执字段</option>
                <option value='configured'>使用配置的结算币种</option>
              </select>
            </Label>
            {receipt.currency_source !== 'configured' && (
              <Label className='grid gap-2'>
                币种字段
                <Input
                  value={fieldValue(receipt.currency_path)}
                  onChange={(e) =>
                    change('receipt', {
                      ...receipt,
                      currency_path: e.target.value || undefined,
                    })
                  }
                />
              </Label>
            )}
            <Label className='grid gap-2'>
              费用格式
              <select
                className='rounded-md border p-1'
                value={fieldValue(receipt.cost_format) || 'atoms'}
                onChange={(e) =>
                  change('receipt', {
                    ...receipt,
                    cost_format: e.target.value,
                    cost_divisor:
                      e.target.value === 'scaled_integer'
                        ? receipt.cost_divisor
                        : undefined,
                  })
                }
              >
                <option value='atoms'>Atoms 整数</option>
                <option value='decimal'>法币十进制</option>
                <option value='scaled_integer'>按比例换算法币</option>
              </select>
            </Label>
            {receipt.cost_format === 'scaled_integer' && (
              <Label className='grid gap-2'>
                每 1 单位法币对应的上游整数额度
                <Input
                  inputMode='numeric'
                  value={fieldValue(receipt.cost_divisor)}
                  onChange={(e) =>
                    change('receipt', {
                      ...receipt,
                      cost_divisor: e.target.value || undefined,
                    })
                  }
                />
              </Label>
            )}
          </div>
        </details>
      )}
      <details
        className='space-y-2'
        onToggle={(e) => {
          if (e.currentTarget.open) setAdvanced(prettyJson(value))
        }}
      >
        <summary className='cursor-pointer text-sm'>高级 JSON</summary>
        <Textarea
          aria-label='高级配置 JSON'
          className='font-mono text-xs'
          rows={4}
          value={advanced ?? ''}
          onChange={(e) => setAdvanced(e.target.value)}
        />
        <Button
          type='button'
          size='sm'
          variant='outline'
          disabled={advanced === null || !parseJsonObject(advanced)}
          onClick={() => {
            const parsed = parseJsonObject(advanced ?? '')
            if (parsed) onChange(parsed)
          }}
        >
          应用 JSON
        </Button>
      </details>
    </div>
  )
}

type Preview = Awaited<
  ReturnType<typeof upstreamApi.testAccountingConnection>
>['data']
function AccountingTestResult({ data }: { data: Preview }) {
  return (
    <ul className='space-y-1 text-sm' role='status'>
      {data.balance_check && (
        <li>
          余额检查 ·{' '}
          {data.balance_check.error ??
            `${data.balance_check.amount} ${data.balance_check.unit}`}
        </li>
      )}
      {data.poll_check && (
        <li>
          查单检查 ·{' '}
          {data.poll_check.error ??
            (data.poll_check.status === 'verified'
              ? '映射通过'
              : data.poll_check.status === 'no_sample'
                ? '连接可用，暂未返回可验证记录'
                : '凭据可用，填写单号后试查')}
        </li>
      )}
      {data.webhook_check && (
        <li>
          回执凭据 ·{' '}
          {data.webhook_check.credential === 'available' ? '可用' : '缺失'}
          {data.webhook_check.signature &&
            data.webhook_check.signature !== 'not_checked' &&
            (data.webhook_check.signature === 'verified'
              ? ' · 验签通过'
              : ' · 验签失败')}
          {data.webhook_check.error && ` · ${data.webhook_check.error}`}
          {data.webhook_check.receipt && (
            <pre className='overflow-auto rounded bg-muted p-1 text-xs'>
              {prettyJson(data.webhook_check.receipt)}
            </pre>
          )}
        </li>
      )}
    </ul>
  )
}
