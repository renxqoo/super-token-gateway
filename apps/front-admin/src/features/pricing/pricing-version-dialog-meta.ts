export type PriceVersionDialogMode =
  'create' | 'adjust' | 'revise' | 'clone_scope'

export const DIALOG_MODE_COPY: Record<
  PriceVersionDialogMode,
  {
    readonly title: string
    readonly submitLabel: string
    readonly effectiveLabel: string
    readonly successToast: string
  }
> = {
  create: {
    title: '新建标准价目版本 · 精确有理数引擎',
    submitLabel: '发布价目版本',
    effectiveLabel: '生效时间（留空立即生效）',
    successToast: '新价目版本已发布并刷新网关配置纪元',
  },
  adjust: {
    title: '调价发布新版本 · 精确有理数引擎',
    submitLabel: '发布新版本',
    effectiveLabel: '生效时间（留空立即生效）',
    successToast: '新价目版本已发布并自动替代旧版',
  },
  revise: {
    title: '修改预约价目 · 精确有理数引擎',
    submitLabel: '保存预约修订',
    effectiveLabel: '预约生效时间（须晚于当前时间）',
    successToast: '已原子撤销原预约并发布新预约版本',
  },
  clone_scope: {
    title: '另存为其他币种/操作 · 精确有理数引擎',
    submitLabel: '发布价目版本',
    effectiveLabel: '生效时间（留空立即生效）',
    successToast: '新维度价目版本已发布并刷新网关配置纪元',
  },
}
