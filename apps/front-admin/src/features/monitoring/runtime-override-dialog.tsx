import { z } from 'zod'
import { parityApi } from '@/api'
import {
  type ChannelRuntimeOverride,
  type ChannelRuntimeOverrideMode,
} from '@/api/upstream'
import {
  FormDialog,
  NumberField,
  SelectField,
  TextField,
} from '@/components/form'

const modeOptions = [
  { value: 'NORMAL', label: '恢复正常（NORMAL）' },
  { value: 'DEWEIGHTED', label: '人工降权（DEWEIGHTED）' },
  { value: 'DRAINED', label: '人工排空 / 摘流（DRAINED）' },
]

const durationOptions = [
  { value: 'permanent', label: '长期有效（直至手动恢复）' },
  { value: '15m', label: '15 分钟后自动恢复' },
  { value: '1h', label: '1 小时后自动恢复' },
  { value: '6h', label: '6 小时后自动恢复' },
  { value: '24h', label: '24 小时后自动恢复' },
]

const durationMsMap: Record<string, number> = {
  '15m': 15 * 60_000,
  '1h': 60 * 60_000,
  '6h': 6 * 60 * 60_000,
  '24h': 24 * 60 * 60_000,
}

const schema = z.object({
  mode: z.enum(['NORMAL', 'DRAINED', 'DEWEIGHTED']),
  weight_factor: z.coerce
    .number()
    .min(0.01, '降权系数需在 0.01 到 1 之间')
    .max(1, '降权系数需在 0.01 到 1 之间'),
  duration: z.enum(['preserve', 'permanent', '15m', '1h', '6h', '24h']),
  reason: z.string().trim().max(500, '原因不能超过 500 个字符'),
})

type RuntimeOverrideDialogProps = {
  channelId: string
  channelName: string
  currentOverride?: ChannelRuntimeOverride | null
  onClose: () => void
}

export function RuntimeOverrideDialog({
  channelId,
  channelName,
  currentOverride,
  onClose,
}: RuntimeOverrideDialogProps) {
  const initialMode: ChannelRuntimeOverrideMode =
    currentOverride?.mode ?? 'DRAINED'

  return (
    <FormDialog
      title={`人工排空 / 降权：${channelName}`}
      description='人工运行时覆盖不修改渠道静态启用开关（channels.enabled），变更经配置纪元广播到全集群节点立即生效。'
      schema={schema}
      defaultValues={{
        mode: initialMode,
        weight_factor: currentOverride?.weight_factor ?? 0.1,
        duration: currentOverride ? 'preserve' : '1h',
        reason: currentOverride?.reason ?? '',
      }}
      successText='运行时覆盖已生效'
      refresh={[
        'channel-health-summary',
        'channel-health',
        'channel-health-events',
        'gateway-health',
      ]}
      onSubmit={(values) => {
        const ms = durationMsMap[values.duration]
        const expiresAt =
          values.mode === 'NORMAL'
            ? null
            : values.duration === 'preserve'
              ? (currentOverride?.expires_at ?? null)
              : ms
                ? new Date(Date.now() + ms).toISOString()
                : null
        return parityApi.setChannelRuntimeOverride(channelId, {
          mode: values.mode,
          ...(values.mode === 'DEWEIGHTED'
            ? { weight_factor: values.weight_factor }
            : {}),
          expires_at: expiresAt,
          ...(values.reason ? { reason: values.reason } : {}),
        })
      }}
      onClose={onClose}
    >
      {({ control, watch }) => {
        const mode = watch('mode')
        return (
          <>
            <SelectField
              control={control}
              name='mode'
              label='控制模式'
              options={modeOptions}
            />
            {mode === 'DEWEIGHTED' && (
              <NumberField
                control={control}
                name='weight_factor'
                label='降权系数（0.01 - 1.0）'
                step={0.05}
                description='0.1 表示将该渠道在路由打分与哈希环中的有效权重降至 10%。'
              />
            )}
            {mode !== 'NORMAL' && (
              <SelectField
                control={control}
                name='duration'
                label='有效期'
                options={
                  currentOverride
                    ? [
                        { value: 'preserve', label: '保留当前有效期' },
                        ...durationOptions,
                      ]
                    : durationOptions
                }
              />
            )}
            <TextField
              control={control}
              name='reason'
              label='操作原因（选填）'
              placeholder='例如：上游维护中 / 临时限流降权'
            />
          </>
        )
      }}
    </FormDialog>
  )
}
