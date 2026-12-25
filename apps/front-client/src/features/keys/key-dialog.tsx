import { useMemo } from 'react'
import { z } from 'zod'
import { keysApi } from '@/api'
import { Amount } from '@gateway/console-ui/display/amount'
import {
  FormDialog,
  MultiSelectField,
  SelectField,
  SwitchField,
  TagInputField,
  TextareaField,
  TextField,
} from '@gateway/console-ui/form'
import {
  isoToLocalInput,
  localInputToIso,
} from '@gateway/console-ui/lib/datetime'
import {
  atomsToDecimal,
  currencyDecimalsFor,
  currencyUnitLabel,
  decimalToAtoms,
  isValidCurrencyAmount,
  resolveCurrencyMetadata,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import { formatTagList, parseTagList } from '@gateway/console-ui/lib/tags'
import {
  optionalDateTime,
  requiredText,
} from '@gateway/console-ui/lib/validation'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { type SettlementCurrency } from '@gateway/kernel'
import {
  type ApiKeyRecord,
  type CreateApiKeyResponse,
  type SpendLimitWindow,
} from '@/api/keys'
import { type MarketplaceModel } from '@/api/marketplace'
import { type MemberAllocationSummary, type OrgKind } from '@/api/orgs'
import { KeyModelLimitsSection } from './key-model-limits-section'

const optionalPosInt = (max: number) =>
  z
    .string()
    .trim()
    .refine(
      (val) =>
        val === '' ||
        (/^[1-9][0-9]*$/.test(val) &&
          Number.isSafeInteger(Number(val)) &&
          Number(val) <= max),
      { error: `请输入 1–${max.toLocaleString()} 的正整数或留空` }
    )

const UNBOUND_MEMBER = '__NONE__'

function parseCidrLines(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function createKeySchema(
  currency: SettlementCurrency,
  currencies?: CurrencyCatalog
) {
  const decimals = currencyDecimalsFor(currency, currencies)
  return z.object({
    name: requiredText('密钥名称', 120),
    member_user_id: z.string(),
    tags_text: z.string().superRefine((raw, ctx) => {
      const parsed = parseTagList(raw)
      if (parsed.length > 32) {
        ctx.addIssue({ code: 'custom', message: '最多配置 32 个标签' })
      }
      if (parsed.some((tag) => tag.length > 64)) {
        ctx.addIssue({
          code: 'custom',
          message: '单个标签长度不能超过 64 个字符',
        })
      }
    }),
    allowed_models: z.array(z.string().trim().min(1).max(150)).max(200),
    allowed_ip_cidrs_text: z.string().superRefine((raw, ctx) => {
      if (parseCidrLines(raw).length > 128) {
        ctx.addIssue({ code: 'custom', message: '最多配置 128 条 IP/CIDR' })
      }
    }),
    rpm_limit: optionalPosInt(1_000_000),
    tpm_limit: optionalPosInt(9_007_199_254_740_991),
    max_concurrency: optionalPosInt(100_000),
    spend_limit_decimal: z
      .string()
      .trim()
      .refine(
        (value) =>
          value === '' ||
          isValidCurrencyAmount(
            value,
            currency,
            { allowZero: true },
            currencies
          ),
        { error: `消费上限必须是非负数字（最多 ${decimals} 位小数）` }
      ),
    spend_limit_window: z.enum(['DAILY', 'MONTHLY', 'LIFETIME']),
    enabled: z.boolean(),
    expires_at: optionalDateTime,
  })
}

export function KeyDialog({
  orgId,
  orgName,
  orgKind,
  isTeamMember,
  myAllocation,
  currency,
  currencies,
  models,
  modelOptions,
  memberOptions,
  canEditModelLimits,
  existing,
  onCreated,
  onClose,
}: {
  orgId: string
  orgName: string
  orgKind: OrgKind
  isTeamMember: boolean
  myAllocation: MemberAllocationSummary | null
  currency: SettlementCurrency
  currencies?: CurrencyCatalog
  models: readonly MarketplaceModel[]
  modelOptions: { value: string; label: string }[]
  memberOptions: { value: string; label: string }[]
  canEditModelLimits: boolean
  existing?: ApiKeyRecord
  onCreated?: (created: CreateApiKeyResponse) => void
  onClose: () => void
}) {
  const schema = useMemo(
    () => createKeySchema(currency, currencies),
    [currency, currencies]
  )
  const currencyMeta = resolveCurrencyMetadata(currency, currencies)
  const expiryInput = isoToLocalInput(existing?.expires_at ?? undefined)
  const isPersonal = orgKind === 'PERSONAL'
  const isRevoked = Boolean(existing?.revoked_at)
  const isLockedByAdmin = Boolean(
    existing && isTeamMember && !existing.enabled && existing.disabled_by_admin
  )

  return (
    <FormDialog
      title={existing ? '编辑 API Key' : '创建 API Key'}
      description={
        existing
          ? isPersonal
            ? '更新启用状态、允许模型、IP 白名单、标签、RPM/TPM、最大并发、消费限额或过期时间。'
            : '更新启用状态、允许模型、IP 白名单、绑定成员子配额、标签、RPM/TPM、最大并发、消费限额或过期时间。'
          : '完整密钥（sk_live_...）仅在创建后展示一次，请立即复制妥善保存。'
      }
      wide
      schema={schema}
      defaultValues={{
        name: existing?.name ?? '',
        member_user_id: existing?.member_user_id ?? UNBOUND_MEMBER,
        tags_text: formatTagList(existing?.tags),
        allowed_models: existing?.allowed_models ?? [],
        allowed_ip_cidrs_text: (existing?.allowed_ip_cidrs ?? []).join('\n'),
        rpm_limit: existing?.rpm_limit ? String(existing.rpm_limit) : '',
        tpm_limit: existing?.tpm_limit ? String(existing.tpm_limit) : '',
        max_concurrency: existing?.max_concurrency
          ? String(existing.max_concurrency)
          : '',
        spend_limit_decimal: existing?.spend_limit_atoms
          ? atomsToDecimal(existing.spend_limit_atoms, currency, currencies)
          : '',
        spend_limit_window:
          (existing?.spend_limit_window as SpendLimitWindow | null) ??
          'MONTHLY',
        enabled: existing?.enabled ?? true,
        expires_at: expiryInput,
      }}
      submitText={existing ? '保存修改' : '创建密钥'}
      successText={existing ? 'API Key 已更新' : 'API Key 已创建'}
      refresh={['client-api-keys']}
      onSubmit={(values) => {
        const spendAtoms = values.spend_limit_decimal
          ? decimalToAtoms(
              values.spend_limit_decimal,
              currency,
              { allowZero: true },
              currencies
            )
          : null
        const spendWindow =
          spendAtoms !== null ? values.spend_limit_window : null
        const allowedModels =
          values.allowed_models.length > 0
            ? [...new Set(values.allowed_models)]
            : null
        const allowedIpCidrs = parseCidrLines(values.allowed_ip_cidrs_text)
        const memberUserId =
          values.member_user_id && values.member_user_id !== UNBOUND_MEMBER
            ? values.member_user_id
            : null
        const tags = parseTagList(values.tags_text)
        const rpmLimit = values.rpm_limit ? Number(values.rpm_limit) : null
        const tpmLimit = values.tpm_limit ? Number(values.tpm_limit) : null
        const maxConcurrency = values.max_concurrency
          ? Number(values.max_concurrency)
          : null

        if (existing) {
          return keysApi.update(orgId, existing.id, {
            name: values.name,
            ...(orgKind === 'TEAM' && !isTeamMember
              ? { member_user_id: memberUserId }
              : {}),
            tags,
            allowed_models: allowedModels,
            allowed_ip_cidrs: allowedIpCidrs,
            rpm_limit: rpmLimit,
            tpm_limit: tpmLimit,
            max_concurrency: maxConcurrency,
            spend_limit_atoms: spendAtoms,
            spend_limit_window: spendWindow,
            ...(!isRevoked && !isLockedByAdmin
              ? { enabled: values.enabled }
              : {}),
            ...(values.expires_at !== localInputToIso(expiryInput)
              ? { expires_at: values.expires_at ?? null }
              : {}),
          })
        }
        return keysApi.create(orgId, {
          name: values.name,
          ...(orgKind === 'TEAM' && !isTeamMember
            ? { member_user_id: memberUserId }
            : {}),
          tags,
          allowed_models: allowedModels,
          allowed_ip_cidrs: allowedIpCidrs,
          rpm_limit: rpmLimit,
          tpm_limit: tpmLimit,
          max_concurrency: maxConcurrency,
          spend_limit_atoms: spendAtoms,
          spend_limit_window: spendWindow,
          ...(values.expires_at ? { expires_at: values.expires_at } : {}),
        })
      }}
      onDone={({ data }) => {
        if (!existing && 'secret_key' in data) {
          onCreated?.(data as CreateApiKeyResponse)
        }
      }}
      onClose={onClose}
    >
      {({ control }) => (
        <>
          <div className='full'>
            <Alert data-testid='key-billing-attribution'>
              <AlertTitle>
                {orgKind === 'PERSONAL'
                  ? `计费归属：个人账户「${orgName}」`
                  : isTeamMember
                    ? `计费归属：组织账户「${orgName}」成员配额`
                    : `计费归属：组织账户「${orgName}」`}
              </AlertTitle>
              <AlertDescription className='text-xs'>
                {orgKind === 'PERSONAL' ? (
                  '此密钥调用产生的费用将直接扣减你的个人钱包余额，与任何组织账户完全隔离。'
                ) : isTeamMember ? (
                  <span className='inline-flex flex-wrap items-center gap-1'>
                    <span>
                      系统将自动绑定你的个人成员子配额，扣减组织配额而不扣减你的个人余额。
                    </span>
                    {myAllocation && (
                      <span>
                        当前剩余配额：
                        <Amount
                          atoms={myAllocation.remaining_atoms}
                          currency={myAllocation.currency}
                          className='font-mono font-medium'
                        />
                      </span>
                    )}
                  </span>
                ) : (
                  <span className='space-y-1'>
                    <span className='block'>
                      此密钥调用产生的费用扣减组织账户钱包；绑定成员后将同步受该成员组织子配额上限约束。
                    </span>
                    {myAllocation && (
                      <span className='block'>
                        你当前拥有组织成员子配额（剩余{' '}
                        <Amount
                          atoms={myAllocation.remaining_atoms}
                          currency={myAllocation.currency}
                          className='font-mono font-medium'
                        />
                        ）：如需计入个人子配额请在下方「绑定成员子配额」中选择自己，不绑定则作为组织公共密钥。
                      </span>
                    )}
                  </span>
                )}
              </AlertDescription>
            </Alert>
          </div>
          {existing && !isRevoked && (
            <div className='full'>
              <SwitchField
                control={control}
                name='enabled'
                label='启用状态'
                disabled={isLockedByAdmin}
                description={
                  isLockedByAdmin
                    ? '该密钥已被管理员禁用，请联系组织管理员恢复'
                    : '关闭后密钥将暂停推理调用，可随时重新启用；不同于永久吊销。'
                }
              />
            </div>
          )}
          <TextField
            control={control}
            name='name'
            label='密钥名称'
            placeholder='例如：Production Backend'
          />
          {orgKind === 'TEAM' && !isTeamMember && (
            <SelectField
              control={control}
              name='member_user_id'
              label='绑定成员子配额（选填）'
              description='绑定后该密钥的推理消费将同步计入该成员的组织子预算配额。'
              options={memberOptions}
            />
          )}
          <div className='full'>
            <TagInputField
              control={control}
              name='tags_text'
              label='标签（选填，逗号分隔）'
              placeholder='例如：prod, backend, team-a'
              description='标签将自动透传至请求日志，便于按业务线或环境检索排障。'
            />
          </div>
          <TextField
            control={control}
            name='spend_limit_decimal'
            label={`消费上限（${currencyUnitLabel(currency, currencies)}，留空不限）`}
            placeholder={currencyMeta.kind === 'VIRTUAL' ? '1000' : '50.00'}
          />
          <SelectField
            control={control}
            name='spend_limit_window'
            label='限额周期'
            options={[
              { value: 'DAILY', label: '按天（DAILY）' },
              { value: 'MONTHLY', label: '按月（MONTHLY）' },
              { value: 'LIFETIME', label: '总计（LIFETIME）' },
            ]}
          />
          <TextField
            control={control}
            name='rpm_limit'
            label='RPM 限制（留空不限）'
            placeholder='600'
          />
          <TextField
            control={control}
            name='tpm_limit'
            label='TPM 限制（留空不限）'
            placeholder='1000000'
          />
          <TextField
            control={control}
            name='max_concurrency'
            label={
              isPersonal
                ? '最大并发数（留空继承账户默认）'
                : '最大并发数（留空继承组织）'
            }
            placeholder='20'
          />
          <TextField
            control={control}
            name='expires_at'
            label='过期时间（选填）'
            type='datetime-local'
          />
          <div className='full'>
            <MultiSelectField
              control={control}
              name='allowed_models'
              label='允许模型白名单（留空允许全部模型）'
              options={modelOptions}
              allowCustom
            />
          </div>
          <div className='full'>
            <TextareaField
              control={control}
              name='allowed_ip_cidrs_text'
              label={
                isPersonal
                  ? 'IP 白名单（CIDR，每行或逗号分隔，留空继承账户默认）'
                  : 'IP 白名单（CIDR，每行或逗号分隔，留空继承组织规则）'
              }
              rows={2}
              code
              description={
                isPersonal
                  ? '例如 203.0.113.10/32 或 2001:db8:1::/48；与账户 IP 白名单取交集（只紧不松）。'
                  : '例如 203.0.113.10/32 或 2001:db8:1::/48；与组织 IP 白名单取交集（只紧不松）。'
              }
            />
          </div>
          {existing && canEditModelLimits && (
            <KeyModelLimitsSection
              orgId={orgId}
              keyId={existing.id}
              models={models}
            />
          )}
        </>
      )}
    </FormDialog>
  )
}
